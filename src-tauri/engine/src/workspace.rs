use crate::types::{Request, RowEdit};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub struct PlannedStatement {
    pub query: String,
    pub args: Vec<Value>,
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

pub fn plan_edit(
    driver: &str,
    req: &Request,
    edit: &RowEdit,
    keys: &[String],
) -> Result<PlannedStatement, String> {
    if edit.values.is_empty() {
        return Err("enter at least one value".to_string());
    }

    let table = format!(
        "{}.{}",
        identifier(driver, namespace(driver, req)),
        identifier(driver, &req.object)
    );
    let mut args = Vec::new();
    let mut bind = |v: Value| -> String {
        args.push(v);
        if driver == "mysql" {
            "?".to_string()
        } else {
            format!("${}", args.len())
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
        let query = format!(
            "INSERT INTO {table} ({}) VALUES ({})",
            cols.join(", "),
            params.join(", ")
        );
        return Ok(PlannedStatement { query, args });
    };

    if keys.is_empty() {
        return Err("updates require a primary key".to_string());
    }

    let mut match_map: BTreeMap<&str, &Value> = BTreeMap::new();
    for key in keys.iter().chain(edit.values.keys()) {
        let Some(orig) = before.get(key) else {
            return Err(format!("missing original field {key}"));
        };
        match_map.insert(key.as_str(), orig);
    }

    let mut where_clauses = Vec::with_capacity(match_map.len());
    for (key, value) in match_map {
        let mut col = identifier(driver, key);
        if value.is_null() {
            where_clauses.push(format!("{col} IS NULL"));
            continue;
        }
        if driver == "mysql" {
            col = format!("BINARY {col}");
        }
        where_clauses.push(format!("{col} = {}", bind(value.clone())));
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
    use serde_json::json;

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
        };

        let stmt = plan_edit("postgres", &req, &edit, &["id".into()]).unwrap();
        assert_eq!(
            stmt.query,
            r#"UPDATE "public"."a""b" SET "name" = $1 WHERE "id" = $2 AND "name" IS NULL"#
        );
        assert_eq!(stmt.args, vec![json!("O'Reilly"), json!("3")]);

        assert!(plan_edit("postgres", &req, &edit, &[]).is_err());
        assert!(plan_edit("postgres", &req, &edit, &["id".into(), "tenant".into()]).is_err());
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
