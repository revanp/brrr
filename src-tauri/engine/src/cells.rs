//! Values on their way from one database to another, and how each of them writes them down.

/// One value, in a form every engine can take. Dates, decimals and the like travel as text, because
/// that loses nothing.
#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Null,
    Bool(bool),
    Int(i64),
    UInt(u64),
    Float(f64),
    Text(String),
    Bytes(Vec<u8>),
}

impl Cell {
    /// Roughly how much memory it takes, to keep batches small.
    pub fn size(&self) -> usize {
        16 + match self {
            Self::Text(text) => text.len(),
            Self::Bytes(bytes) => bytes.len(),
            _ => 0,
        }
    }

    /// MySQL can hold dates that exist nowhere else.
    fn is_zero_date(&self) -> bool {
        matches!(self, Self::Text(text) if text.starts_with("0000-00-00"))
    }
}

/// How values go into a column, from the name of its type.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Bytes,
    Bool,
    /// The number of bits.
    Bit(usize),
    Date,
    /// SQLite would turn text in such a column into a number.
    Numeric,
    Other,
}

pub fn kind(driver: &str, name: &str) -> Kind {
    let name = name.trim().to_lowercase();
    let word = name
        .split(|c: char| !c.is_alphanumeric())
        .next()
        .unwrap_or_default();
    match (driver, word) {
        (_, _) if name.ends_with(']') => Kind::Other,
        ("postgres", "bytea") => Kind::Bytes,
        ("postgres", "boolean" | "bool") => Kind::Bool,
        ("postgres" | "mysql", "bit") if !name.contains("varying") => {
            let size = name.split(['(', ')']).nth(1).and_then(|n| n.parse().ok());
            Kind::Bit(size.unwrap_or(1))
        }
        (_, "date" | "datetime" | "timestamp" | "timestamptz") => Kind::Date,
        ("sqlite", _) => {
            let has = |part: &str| name.contains(part);
            if name.is_empty() || ["char", "clob", "text", "blob"].into_iter().any(has) {
                Kind::Other
            } else {
                Kind::Numeric
            }
        }
        _ => Kind::Other,
    }
}

/// Adapts a value to a column of another engine. Fails when that would change what it says.
/// The second part tells that a date without a day became NULL.
pub fn fit(driver: &str, kind: Kind, cell: Cell) -> Result<(Cell, bool), String> {
    if driver != "mysql" && kind == Kind::Date && cell.is_zero_date() {
        return Ok((Cell::Null, true));
    }
    let fitted = match (driver, kind, cell) {
        ("postgres", Kind::Bool, Cell::Int(v)) => Cell::Bool(v != 0),
        ("postgres", Kind::Bool, Cell::UInt(v)) => Cell::Bool(v != 0),
        ("postgres", Kind::Bit(size), Cell::UInt(v)) => Cell::Text(format!("{v:0size$b}")),
        ("postgres", Kind::Bytes, Cell::Text(v)) => Cell::Bytes(v.into_bytes()),
        ("postgres", kind, Cell::Bytes(v)) if kind != Kind::Bytes => {
            Cell::Text(String::from_utf8(v).map_err(|_| "it holds bytes, not text")?)
        }
        ("mysql", Kind::Bit(_), Cell::Text(v)) => {
            Cell::UInt(u64::from_str_radix(&v, 2).map_err(|_| "it isn’t a row of up to 64 bits")?)
        }
        ("sqlite", _, Cell::UInt(v)) => {
            Cell::Int(i64::try_from(v).map_err(|_| "SQLite can’t hold a number this large")?)
        }
        ("sqlite", Kind::Numeric, Cell::Text(v)) => {
            let digits = v.split(['e', 'E']).next().unwrap_or_default();
            let digits = digits.trim_start_matches(['-', '+', '0', '.']);
            let count = digits.bytes().filter(u8::is_ascii_digit).count();
            if count > 15 && v.parse::<f64>().is_ok() && v.parse::<i64>().is_err() {
                return Err("SQLite would round this number. Use a text column for it".into());
            }
            Cell::Text(v)
        }
        (_, _, cell) => cell,
    };
    Ok((fitted, false))
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

pub fn unhex(text: &str) -> Option<Vec<u8>> {
    let digits = text.strip_prefix("\\x")?.as_bytes();
    let digit = |b: u8| char::from(b).to_digit(16).map(|d| d as u8);
    digits
        .chunks(2)
        .map(|pair| Some(digit(pair[0])? << 4 | digit(*pair.get(1)?)?))
        .collect()
}

/// Appends one value the way PostgreSQL's COPY reads it.
pub fn copy_text(cell: &Cell, out: &mut Vec<u8>) {
    match cell {
        Cell::Null => out.extend_from_slice(b"\\N"),
        Cell::Bool(v) => out.push(if *v { b't' } else { b'f' }),
        Cell::Int(v) => out.extend_from_slice(v.to_string().as_bytes()),
        Cell::UInt(v) => out.extend_from_slice(v.to_string().as_bytes()),
        Cell::Float(v) => out.extend_from_slice(v.to_string().as_bytes()),
        Cell::Bytes(v) => {
            out.extend_from_slice(b"\\\\x");
            out.extend_from_slice(hex(v).as_bytes());
        }
        Cell::Text(v) => {
            for byte in v.bytes() {
                match byte {
                    b'\\' => out.extend_from_slice(b"\\\\"),
                    b'\t' => out.extend_from_slice(b"\\t"),
                    b'\n' => out.extend_from_slice(b"\\n"),
                    b'\r' => out.extend_from_slice(b"\\r"),
                    byte => out.push(byte),
                }
            }
        }
    }
}

/// Appends one value as SQL. MySQL has to have backslash escapes on, and PostgreSQL off, as is usual.
pub fn literal(driver: &str, cell: &Cell, out: &mut Vec<u8>) -> Result<(), String> {
    let mysql = driver == "mysql";
    match cell {
        Cell::Null => out.extend_from_slice(b"NULL"),
        Cell::Bool(v) if driver == "postgres" => {
            out.extend_from_slice(if *v { b"true" } else { b"false" });
        }
        Cell::Bool(v) => out.push(if *v { b'1' } else { b'0' }),
        Cell::Int(v) => out.extend_from_slice(v.to_string().as_bytes()),
        Cell::UInt(v) => out.extend_from_slice(v.to_string().as_bytes()),
        Cell::Float(v) if v.is_finite() => out.extend_from_slice(format!("{v:?}").as_bytes()),
        Cell::Float(v) if driver == "postgres" => {
            out.extend_from_slice(format!("'{v}'").as_bytes());
        }
        Cell::Float(_) => return Err("it isn’t a finite number".into()),
        Cell::Bytes(v) => {
            let (open, close) = match driver {
                "postgres" => ("'\\x", "'"),
                _ => ("X'", "'"),
            };
            out.extend_from_slice(open.as_bytes());
            out.extend_from_slice(hex(v).as_bytes());
            out.extend_from_slice(close.as_bytes());
        }
        Cell::Text(v) => {
            if !mysql && v.contains('\0') {
                return Err("it holds a zero byte, which text can’t have here".into());
            }
            out.push(b'\'');
            for byte in v.bytes() {
                match byte {
                    b'\'' => out.extend_from_slice(b"''"),
                    b'\\' if mysql => out.extend_from_slice(b"\\\\"),
                    0 if mysql => out.extend_from_slice(b"\\0"),
                    0x1a if mysql => out.extend_from_slice(b"\\Z"),
                    byte => out.push(byte),
                }
            }
            out.push(b'\'');
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sql(driver: &str, cell: Cell) -> String {
        let mut out = Vec::new();
        literal(driver, &cell, &mut out).unwrap();
        String::from_utf8(out).unwrap()
    }
    fn text(value: &str) -> Cell {
        Cell::Text(value.into())
    }

    #[test]
    fn writes_values_as_each_engine_reads_them() {
        assert_eq!(sql("mysql", text("it's \\ \0")), "'it''s \\\\ \\0'");
        assert_eq!(sql("postgres", text("it's \\")), "'it''s \\'");
        assert_eq!(sql("postgres", Cell::Bytes(vec![0, 255])), "'\\x00ff'");
        assert_eq!(sql("sqlite", Cell::Bytes(vec![0, 255])), "X'00ff'");
        assert_eq!(sql("sqlite", Cell::Bool(true)), "1");
        assert!(literal("sqlite", &Cell::Float(f64::NAN), &mut Vec::new()).is_err());
        let mut out = Vec::new();
        copy_text(&text("a\tb\\\n"), &mut out);
        assert_eq!(out, b"a\\tb\\\\\\n");
        assert_eq!(unhex("\\x00fF"), Some(vec![0, 255]));
        assert_eq!(unhex("\\x0"), None);
    }

    #[test]
    fn fits_values_or_refuses_to_change_them() {
        let fits = |driver, name, cell| fit(driver, kind(driver, name), cell);
        assert_eq!(
            fits("postgres", "boolean", Cell::UInt(1)),
            Ok((Cell::Bool(true), false))
        );
        assert_eq!(
            fits("postgres", "bit(4)", Cell::UInt(5)),
            Ok((text("0101"), false))
        );
        assert_eq!(
            fits("mysql", "bit(4)", text("0101")),
            Ok((Cell::UInt(5), false))
        );
        let zero = || text("0000-00-00 00:00:00");
        assert_eq!(
            fits("postgres", "timestamp(6)", zero()),
            Ok((Cell::Null, true))
        );
        assert_eq!(fits("mysql", "datetime", zero()), Ok((zero(), false)));
        assert!(fits("sqlite", "integer", Cell::UInt(u64::MAX)).is_err());
        let long = "12345678901234.5678";
        assert!(fits("sqlite", "numeric(18,4)", text(long)).is_err());
        assert_eq!(fits("sqlite", "text", text(long)), Ok((text(long), false)));
        assert!(fits("sqlite", "integer", text("9007199254740993")).is_ok());
        assert!(fits("postgres", "text", Cell::Bytes(vec![255])).is_err());
    }
}
