use crate::types::{Condition, Request, RowEdit, PAGE_LIMIT};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub struct PlannedStatement {
    pub query: String,
    pub args: Vec<Value>,
}

/// A column as the server's catalog describes it.
#[derive(Debug, Clone, Default)]
pub struct Column {
    pub name: String,
    pub kind: String,
    /// Its position in the primary key.
    pub key: Option<i64>,
}

impl Column {
    fn numeric(&self) -> bool {
        matches!(
            self.kind.as_str(),
            "tinyint"
                | "smallint"
                | "mediumint"
                | "int"
                | "bigint"
                | "decimal"
                | "float"
                | "double"
                | "year"
                | "bit"
        )
    }
}

fn keys(columns: &[Column]) -> Vec<&str> {
    let mut keys: Vec<_> = columns.iter().filter(|c| c.key.is_some()).collect();
    keys.sort_by_key(|c| c.key);
    keys.into_iter().map(|c| c.name.as_str()).collect()
}

pub fn identifier(driver: &str, name: &str) -> String {
    let quote = if driver == "mysql" { '`' } else { '"' };
    let escaped = name.replace(quote, &format!("{quote}{quote}"));
    format!("{quote}{escaped}{quote}")
}

pub fn namespace<'a>(driver: &str, req: &'a Request) -> &'a str {
    if driver == "mysql" {
        &req.database
    } else {
        &req.schema
    }
}

fn table(driver: &str, req: &Request) -> String {
    format!(
        "{}.{}",
        identifier(driver, namespace(driver, req)),
        identifier(driver, &req.object)
    )
}

/// PostgreSQL types without an `=`, or with one that compares something else, such as areas.
fn incomparable(kind: &str) -> bool {
    matches!(
        kind.trim_end_matches("[]"),
        "json" | "xml" | "point" | "polygon" | "box" | "circle" | "path" | "line"
    )
}

enum Affinity {
    Number,
    Text,
    None,
}

/// What SQLite converts values to in a column of this type: <https://sqlite.org/datatype3.html>.
fn affinity(kind: &str) -> Affinity {
    let kind = kind.to_uppercase();
    let has = |parts: &[&str]| parts.iter().any(|part| kind.contains(part));
    if has(&["INT"]) {
        Affinity::Number
    } else if has(&["CHAR", "CLOB", "TEXT"]) {
        Affinity::Text
    } else if kind.is_empty() || has(&["BLOB"]) || kind == "ANY" {
        Affinity::None
    } else {
        Affinity::Number
    }
}

/// MySQL types whose bytes are shown as text, so what was shown can't be compared.
fn unreadable(kind: &str) -> bool {
    kind.ends_with("blob")
        || kind.ends_with("binary")
        || matches!(kind, "bit" | "geometry" | "vector" | "point")
}

pub fn page_size(req: &Request) -> Result<usize, String> {
    match req.limit {
        0 => Ok(50),
        size if size <= PAGE_LIMIT => Ok(size),
        _ => Err(format!("show at most {PAGE_LIMIT} rows at once")),
    }
}

/// Reads one page of a table, and one row more to learn whether there is a next page.
///
/// Column names have to exist, operators come from a fixed list, and values are always bound.
pub fn plan_page(
    driver: &str,
    req: &Request,
    columns: &[Column],
) -> Result<PlannedStatement, String> {
    if req.offset < 0 {
        return Err("invalid offset".to_string());
    }
    let size = page_size(req)?;
    let mut query = format!("SELECT * FROM {}", table(driver, req));
    let mut args = Vec::new();
    let mut parts = Vec::with_capacity(req.conditions.len());
    for condition in &req.conditions {
        parts.push(plan_condition(driver, condition, columns, &mut args)?);
    }
    if !parts.is_empty() {
        query.push_str(" WHERE ");
        query.push_str(&parts.join(if req.any { " OR " } else { " AND " }));
    }

    // The primary key comes last, because rows that sort equal could otherwise move between pages.
    let mut order = Vec::new();
    if let Some(chosen) = &req.order {
        let column = find(columns, &chosen.column)?;
        let direction = if chosen.descending { "DESC" } else { "ASC" };
        order.push(format!("{} {direction}", identifier(driver, &column.name)));
    }
    for key in keys(columns) {
        if req.order.as_ref().is_none_or(|o| o.column != key) {
            order.push(identifier(driver, key));
        }
    }
    if !order.is_empty() {
        query.push_str(" ORDER BY ");
        query.push_str(&order.join(", "));
    }
    query.push_str(&format!(" LIMIT {} OFFSET {}", size + 1, req.offset));
    Ok(PlannedStatement { query, args })
}

fn find<'a>(columns: &'a [Column], name: &str) -> Result<&'a Column, String> {
    columns
        .iter()
        .find(|c| c.name == name)
        .ok_or_else(|| format!("there is no column {name} anymore. Refresh the table"))
}

fn plan_condition(
    driver: &str,
    condition: &Condition,
    columns: &[Column],
    args: &mut Vec<Value>,
) -> Result<String, String> {
    let column = find(columns, &condition.column)?;
    let name = identifier(driver, &column.name);
    let values = &condition.values;
    let expected = match condition.operator.as_str() {
        "null" | "notnull" => values.is_empty(),
        "between" => values.len() == 2,
        "in" => (1..=PAGE_LIMIT).contains(&values.len()),
        _ => values.len() == 1,
    };
    if !expected {
        return Err(format!("enter a value for {}", column.name));
    }

    let mut placeholder = |value: Value| {
        args.push(value);
        if driver == "postgres" {
            format!("${}", args.len())
        } else {
            "?".to_string()
        }
    };
    if let "contains" | "starts" = condition.operator.as_str() {
        let text = values[0]
            .replace('!', "!!")
            .replace('%', "!%")
            .replace('_', "!_");
        let start = if condition.operator == "contains" {
            "%"
        } else {
            ""
        };
        let bound = placeholder(Value::String(format!("{start}{text}%")));
        // MySQL and SQLite already ignore case here.
        return Ok(if driver == "postgres" {
            format!("{name}::text ILIKE {bound} ESCAPE '!'")
        } else {
            format!("{name} LIKE {bound} ESCAPE '!'")
        });
    }

    let mut bound = Vec::with_capacity(values.len());
    for value in values {
        if driver == "sqlite" && matches!(affinity(&column.kind), Affinity::None) {
            // Such a column compares a number only with a number.
            let number = value.trim().parse::<i64>().map(Value::from);
            let number = number.or_else(|_| value.trim().parse::<f64>().map(Value::from));
            bound.push(placeholder(
                number
                    .ok()
                    .filter(|v| !v.is_null())
                    .unwrap_or_else(|| value.clone().into()),
            ));
            continue;
        }
        if driver != "mysql" || !column.numeric() {
            bound.push(placeholder(Value::String(value.clone())));
            continue;
        }
        // MySQL would read any other text as 0, and compares numbers in text as doubles.
        let value = value.trim();
        let number: f64 = value
            .parse()
            .ok()
            .filter(|n: &f64| n.is_finite())
            .ok_or_else(|| format!("{} needs a number, not “{value}”", column.name))?;
        if let Ok(whole) = value.parse::<i64>() {
            bound.push(placeholder(whole.into()));
        } else if column.kind == "decimal" || value.parse::<u64>().is_ok() {
            let exact = placeholder(Value::String(value.to_string()));
            bound.push(format!("CAST({exact} AS DECIMAL(65,30))"));
        } else {
            bound.push(placeholder(number.into()));
        }
    }
    Ok(match condition.operator.as_str() {
        "null" => format!("{name} IS NULL"),
        "notnull" => format!("{name} IS NOT NULL"),
        "between" => format!("{name} BETWEEN {} AND {}", bound[0], bound[1]),
        "in" => format!("{name} IN ({})", bound.join(", ")),
        "!=" => format!("{name} <> {}", bound[0]),
        operator @ ("=" | "<" | "<=" | ">" | ">=") => format!("{name} {operator} {}", bound[0]),
        _ => return Err("unknown filter operator".to_string()),
    })
}

pub fn plan_edit(
    driver: &str,
    req: &Request,
    edit: &RowEdit,
    columns: &[Column],
) -> Result<PlannedStatement, String> {
    if edit.values.is_empty() && !edit.remove {
        return Err("enter at least one value".to_string());
    }

    let table = table(driver, req);
    let mut args = Vec::new();
    let mut bind = |v: Value| -> String {
        args.push(v);
        if driver == "postgres" {
            format!("${}", args.len())
        } else {
            "?".to_string()
        }
    };

    let mut cols = Vec::with_capacity(edit.values.len());
    let mut params = Vec::with_capacity(edit.values.len());
    let mut set_clauses = Vec::with_capacity(edit.values.len());

    // BTreeMap keeps keys sorted deterministically, matching sortedKeys() in Go.
    for (k, v) in &edit.values {
        let col = identifier(driver, k);
        let placeholder = bind(v.clone());
        cols.push(col.clone());
        params.push(placeholder.clone());
        set_clauses.push(format!("{col} = {placeholder}"));
    }

    let Some(before) = &edit.before else {
        if edit.remove {
            return Err("choose a saved row to delete".to_string());
        }
        let query = format!(
            "INSERT INTO {table} ({}) VALUES ({})",
            cols.join(", "),
            params.join(", ")
        );
        return Ok(PlannedStatement { query, args });
    };

    let keys = keys(columns);
    if keys.is_empty() {
        return Err("changing or deleting rows requires a primary key".to_string());
    }

    // A deleted row has to be exactly what was reviewed, as far as Brrr could show it.
    let reviewed = columns
        .iter()
        .filter(|c| edit.remove && !(driver == "mysql" && unreadable(&c.kind)))
        .map(|c| c.name.as_str());
    let mut match_map: BTreeMap<&str, &Value> = BTreeMap::new();
    for key in keys
        .iter()
        .copied()
        .chain(edit.values.keys().map(String::as_str))
        .chain(reviewed)
    {
        let Some(orig) = before.get(key) else {
            return Err(format!("missing original field {key}"));
        };
        match_map.insert(key, orig);
    }

    let mut where_clauses = Vec::with_capacity(match_map.len());
    for (key, value) in match_map {
        let mut col = identifier(driver, key);
        if value.is_null() {
            where_clauses.push(format!("{col} IS NULL"));
            continue;
        }
        if driver == "mysql" {
            // BINARY compares exactly but can't use an index, so find the row by its key first.
            if keys.contains(&key) {
                where_clauses.push(format!("{col} = {}", bind(value.clone())));
            }
            col = format!("BINARY {col}");
        }
        let kind = columns
            .iter()
            .find(|c| c.name == key)
            .map_or("", |c| c.kind.as_str());
        if driver == "postgres" && incomparable(kind) {
            col.push_str("::text");
        }
        if driver == "sqlite" {
            match affinity(kind) {
                Affinity::Number => {}
                // The column may ignore case, which would hide someone else's change.
                Affinity::Text => {
                    if keys.contains(&key) {
                        where_clauses.push(format!("{col} = {}", bind(value.clone())));
                    }
                    col.push_str(" COLLATE BINARY");
                }
                // Nothing converts what was shown back to the type it is stored as.
                Affinity::None => {
                    where_clauses.push(format!(
                        "(CAST({col} AS TEXT) = {} OR quote({col}) = {})",
                        bind(value.clone()),
                        bind(value.clone())
                    ));
                    continue;
                }
            }
        }
        where_clauses.push(format!("{col} = {}", bind(value.clone())));
    }

    if edit.remove {
        let query = format!("DELETE FROM {table} WHERE {}", where_clauses.join(" AND "));
        return Ok(PlannedStatement { query, args });
    }
    let query = format!(
        "UPDATE {table} SET {} WHERE {}",
        set_clauses.join(", "),
        where_clauses.join(" AND ")
    );
    Ok(PlannedStatement { query, args })
}

pub fn build_diagram(
    rows: Vec<(String, String, String, Option<String>)>,
) -> Vec<(String, Vec<[String; 3]>)> {
    let mut data: Vec<(String, Vec<[String; 3]>)> = Vec::new();
    for (table, col, typ, reference) in rows {
        let entry = [col, typ, reference.unwrap_or_default()];
        match data.last_mut() {
            Some((current, fields)) if *current == table => fields.push(entry),
            _ => data.push((table, vec![entry])),
        }
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Order;
    use serde_json::json;

    fn columns(list: &[(&str, &str, Option<i64>)]) -> Vec<Column> {
        list.iter()
            .map(|(name, kind, key)| Column {
                name: name.to_string(),
                kind: kind.to_string(),
                key: *key,
            })
            .collect()
    }

    fn condition(column: &str, operator: &str, values: &[&str]) -> Condition {
        Condition {
            column: column.into(),
            operator: operator.into(),
            values: values.iter().map(|v| v.to_string()).collect(),
        }
    }

    #[test]
    fn pages_bind_values_and_end_with_the_key() {
        let columns = columns(&[
            ("b", "int", Some(2)),
            ("a", "int", Some(1)),
            ("name", "text", None),
        ]);
        let mut req = Request {
            schema: "public".into(),
            object: "t".into(),
            offset: 50,
            ..Default::default()
        };
        assert_eq!(
            plan_page("postgres", &req, &columns).unwrap().query,
            r#"SELECT * FROM "public"."t" ORDER BY "a", "b" LIMIT 51 OFFSET 50"#
        );
        req.order = Some(Order {
            column: "b".into(),
            descending: true,
        });
        req.any = true;
        req.conditions = vec![
            condition("name", "contains", &["50%_!' OR 1=1"]),
            condition("a", "between", &["1", "2"]),
            condition("name", "null", &[]),
        ];
        let page = plan_page("postgres", &req, &columns).unwrap();
        assert_eq!(
            page.query,
            r#"SELECT * FROM "public"."t" WHERE "name"::text ILIKE $1 ESCAPE '!' OR "a" BETWEEN $2 AND $3 OR "name" IS NULL ORDER BY "b" DESC, "a" LIMIT 51 OFFSET 50"#
        );
        assert_eq!(
            page.args,
            [json!("%50!%!_!!' OR 1=1%"), json!("1"), json!("2")]
        );

        for wrong in [
            condition("gone", "=", &["1"]),
            condition("a", "= 1 OR", &["1"]),
            condition("a", "=", &[]),
            condition("a", "between", &["1"]),
        ] {
            req.conditions = vec![wrong];
            assert!(plan_page("postgres", &req, &columns).is_err());
        }
        req.conditions.clear();
        req.limit = 1001;
        assert!(plan_page("postgres", &req, &columns).is_err());
    }

    #[test]
    fn mysql_numbers_are_compared_as_numbers() {
        let columns = columns(&[("id", "bigint", Some(1)), ("price", "decimal", None)]);
        let mut req = Request {
            database: "d".into(),
            object: "t".into(),
            conditions: vec![
                condition("id", "=", &["9007199254740993"]),
                condition("price", ">", &["12.50"]),
            ],
            ..Default::default()
        };
        let page = plan_page("mysql", &req, &columns).unwrap();
        assert_eq!(
            page.query,
            "SELECT * FROM `d`.`t` WHERE `id` = ? AND `price` > CAST(? AS DECIMAL(65,30)) ORDER BY `id` LIMIT 51 OFFSET 0"
        );
        assert_eq!(page.args, [json!(9007199254740993_i64), json!("12.50")]);
        req.conditions = vec![condition("id", "=", &["abc"])];
        assert!(plan_page("mysql", &req, &columns).is_err());
    }

    #[test]
    fn deleting_checks_the_whole_row() {
        let columns = columns(&[
            ("id", "integer", Some(1)),
            ("data", "json", None),
            ("note", "text", None),
        ]);
        let req = Request {
            schema: "public".into(),
            object: "t".into(),
            ..Default::default()
        };
        let mut edit = RowEdit {
            before: Some(BTreeMap::from([
                ("id".into(), json!("3")),
                ("data".into(), json!("{}")),
                ("note".into(), Value::Null),
            ])),
            remove: true,
            ..Default::default()
        };
        assert_eq!(
            plan_edit("postgres", &req, &edit, &columns).unwrap().query,
            r#"DELETE FROM "public"."t" WHERE "data"::text = $1 AND "id" = $2 AND "note" IS NULL"#
        );
        assert!(plan_edit("postgres", &req, &edit, &columns[1..]).is_err());
        edit.before = None;
        assert!(plan_edit("postgres", &req, &edit, &columns).is_err());
    }

    #[test]
    fn test_plan_edit_postgres_update() {
        let req = Request {
            schema: "public".into(),
            object: r#"a"b"#.into(),
            ..Default::default()
        };
        let mut before = BTreeMap::new();
        before.insert("id".into(), json!("3"));
        before.insert("name".into(), Value::Null);
        let mut values = BTreeMap::new();
        values.insert("name".into(), json!("O'Reilly"));
        let edit = RowEdit {
            before: Some(before),
            values,
            remove: false,
        };

        let stmt = plan_edit("postgres", &req, &edit, &columns(&[("id", "int", Some(1))])).unwrap();
        assert_eq!(
            stmt.query,
            r#"UPDATE "public"."a""b" SET "name" = $1 WHERE "id" = $2 AND "name" IS NULL"#
        );
        assert_eq!(stmt.args, vec![json!("O'Reilly"), json!("3")]);

        assert!(plan_edit("postgres", &req, &edit, &[]).is_err());
        let two = columns(&[("id", "int", Some(1)), ("tenant", "int", Some(2))]);
        assert!(plan_edit("postgres", &req, &edit, &two).is_err());
    }

    #[test]
    fn test_plan_edit_mysql_insert() {
        let req = Request {
            database: "store".into(),
            object: "items".into(),
            ..Default::default()
        };
        let mut values = BTreeMap::new();
        values.insert("name".into(), json!("book"));
        values.insert("id".into(), json!("1"));
        let edit = RowEdit {
            before: None,
            values,
            remove: false,
        };

        let stmt = plan_edit("mysql", &req, &edit, &[]).unwrap();
        assert_eq!(
            stmt.query,
            "INSERT INTO `store`.`items` (`id`, `name`) VALUES (?, ?)"
        );
        assert_eq!(stmt.args, vec![json!("1"), json!("book")]);

        assert!(plan_edit("mysql", &req, &RowEdit::default(), &[]).is_err());
    }

    #[test]
    fn test_build_diagram_groups_by_table() {
        let rows = vec![
            ("users".into(), "id".into(), "int".into(), None),
            ("users".into(), "name".into(), "text".into(), None),
            (
                "orders".into(),
                "user_id".into(),
                "int".into(),
                Some("users".into()),
            ),
        ];
        let diagram = build_diagram(rows);
        assert_eq!(diagram.len(), 2);
        assert_eq!(diagram[0].0, "users");
        assert_eq!(diagram[0].1.len(), 2);
        assert_eq!(diagram[1].0, "orders");
        assert_eq!(diagram[1].1[0], ["user_id", "int", "users"]);
    }
}
