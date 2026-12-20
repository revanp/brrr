package main

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
)

type rowEdit struct{ Before, Values map[string]any }
type statement struct {
	query string
	args  []any
}

func (c *connection) namespace(r request) string {
	if c.driver == "mysql" {
		return r.Database
	}
	return r.Schema
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func (c *connection) planEdit(r request, e rowEdit, keys []string) (statement, error) {
	var s statement
	if len(e.Values) == 0 {
		return s, fmt.Errorf("enter at least one value")
	}
	table := c.identifier(c.namespace(r)) + "." + c.identifier(r.Object)
	bind := func(v any) string {
		s.args = append(s.args, v)
		if c.driver == "mysql" {
			return "?"
		}
		return fmt.Sprintf("$%d", len(s.args))
	}
	var cols, params, set, where []string
	for _, k := range sortedKeys(e.Values) {
		col, val := c.identifier(k), bind(e.Values[k])
		cols = append(cols, col)
		params = append(params, val)
		set = append(set, col+" = "+val)
	}
	if e.Before == nil {
		s.query = "INSERT INTO " + table + " (" + strings.Join(cols, ", ") + ") VALUES (" + strings.Join(params, ", ") + ")"
		return s, nil
	}
	if len(keys) == 0 {
		return s, fmt.Errorf("updates require a primary key")
	}
	match := map[string]any{}
	for _, key := range append(keys, sortedKeys(e.Values)...) {
		v, ok := e.Before[key]
		if !ok {
			return s, fmt.Errorf("missing original field %s", key)
		}
		match[key] = v
	}
	for _, key := range sortedKeys(match) {
		col := c.identifier(key)
		if match[key] == nil {
			where = append(where, col+" IS NULL")
			continue
		}
		if c.driver == "mysql" {
			col = "BINARY " + col
		}
		where = append(where, col+" = "+bind(match[key]))
	}
	s.query = "UPDATE " + table + " SET " + strings.Join(set, ", ") + " WHERE " + strings.Join(where, " AND ")
	return s, nil
}

func (c *connection) editRows(ctx context.Context, r request) (any, error) {
	if len(r.Edits) == 0 {
		return nil, fmt.Errorf("empty change set")
	}
	tx, err := c.sql.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	schema := c.namespace(r)
	query := `SELECT k.column_name FROM information_schema.table_constraints t JOIN information_schema.key_column_usage k
 USING (constraint_catalog,constraint_schema,constraint_name,table_schema,table_name)
 WHERE t.constraint_type='PRIMARY KEY' AND t.table_schema=$1 AND t.table_name=$2`
	if c.driver == "mysql" {
		var engine string
		if err := tx.QueryRowContext(ctx, "SELECT engine FROM information_schema.tables WHERE table_schema=? AND table_name=?", schema, r.Object).Scan(&engine); err != nil {
			return nil, err
		}
		if !strings.EqualFold(engine, "InnoDB") {
			return nil, fmt.Errorf("editing requires InnoDB")
		}
		query = "SELECT column_name FROM information_schema.key_column_usage WHERE constraint_name='PRIMARY' AND table_schema=? AND table_name=?"
	}
	rows, err := tx.QueryContext(ctx, query, schema, r.Object)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		keys = append(keys, k)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var preview []string
	for _, e := range r.Edits {
		s, err := c.planEdit(r, e, keys)
		if err != nil {
			return nil, err
		}
		if r.Action == "plan" {
			preview = append(preview, s.query+";")
			continue
		}
		res, err := tx.ExecContext(ctx, s.query, s.args...)
		if err != nil {
			return nil, err
		}
		n, err := res.RowsAffected()
		if err != nil || n != 1 {
			return nil, fmt.Errorf("expected one changed row, got %d. Refresh and review the record", n)
		}
	}
	if r.Action == "plan" {
		return strings.Join(preview, "\n"), nil
	}
	return nil, tx.Commit()
}

func (c *connection) diagram(ctx context.Context, r request) (any, error) {
	query := `SELECT c.table_name,c.column_name,c.data_type,f.ref FROM information_schema.columns c LEFT JOIN (
 SELECT k.table_schema,k.table_name,k.column_name,u.table_name AS ref FROM information_schema.key_column_usage k
 JOIN information_schema.referential_constraints rc USING (constraint_catalog,constraint_schema,constraint_name)
 JOIN information_schema.key_column_usage u ON u.constraint_catalog=rc.unique_constraint_catalog AND u.constraint_schema=rc.unique_constraint_schema AND u.constraint_name=rc.unique_constraint_name AND u.ordinal_position=k.position_in_unique_constraint AND u.table_schema=k.table_schema
 ) f USING(table_schema,table_name,column_name) WHERE c.table_schema=$1 ORDER BY c.table_name,c.ordinal_position`
	if c.driver == "mysql" {
		query = `SELECT c.table_name,c.column_name,c.data_type,k.referenced_table_name FROM information_schema.columns c LEFT JOIN information_schema.key_column_usage k ON k.table_schema=c.table_schema AND k.table_name=c.table_name AND k.column_name=c.column_name AND k.referenced_table_schema=c.table_schema WHERE c.table_schema=? ORDER BY c.table_name,c.ordinal_position`
	}
	rows, err := c.sql.QueryContext(ctx, query, c.namespace(r))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	data := [][]any{}
	var fields [][]string
	var previous string
	for rows.Next() {
		var table, col, typ string
		var ref sql.NullString
		if err := rows.Scan(&table, &col, &typ, &ref); err != nil {
			return nil, err
		}
		if table != previous {
			fields = nil
			data = append(data, []any{table, nil})
			previous = table
		}
		fields = append(fields, []string{col, typ, ref.String})
		data[len(data)-1][1] = fields
	}
	return data, rows.Err()
}

// Return one row per index or constraint, including compound definitions.
func (c *connection) tableMetadata(ctx context.Context, r request) (result, error) {
	query := `SELECT idx.relname, pg_get_indexdef(idx.oid),
 CASE WHEN con.oid IS NULL THEN 'index' ELSE 'constraint' END
 FROM pg_catalog.pg_index i
 JOIN pg_catalog.pg_class t ON t.oid=i.indrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_catalog.pg_class idx ON idx.oid=i.indexrelid
 LEFT JOIN pg_catalog.pg_constraint con ON con.conindid=idx.oid AND con.conrelid=t.oid AND con.contype IN ('p','u','x')
 WHERE n.nspname=$1 AND t.relname=$2 ORDER BY idx.relname`
	if r.Action == "foreignKeys" {
		query = `SELECT con.conname, pg_get_constraintdef(con.oid), 'foreign key'
 FROM pg_catalog.pg_constraint con
 JOIN pg_catalog.pg_class t ON t.oid=con.conrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 WHERE n.nspname=$1 AND t.relname=$2 AND con.contype='f' ORDER BY con.conname`
	}
	if c.driver == "mysql" {
		query = `SELECT INDEX_NAME, CONCAT(IF(MIN(NON_UNIQUE)=0,'UNIQUE ',''), MIN(INDEX_TYPE),' (',GROUP_CONCAT(COALESCE(COLUMN_NAME,'expression') ORDER BY SEQ_IN_INDEX SEPARATOR ', '),')'),
 IF(INDEX_NAME='PRIMARY','constraint','index')
 FROM information_schema.statistics WHERE TABLE_SCHEMA=? AND TABLE_NAME=? GROUP BY INDEX_NAME ORDER BY INDEX_NAME`
		if r.Action == "foreignKeys" {
			query = `SELECT CONSTRAINT_NAME, GROUP_CONCAT(CONCAT(COLUMN_NAME,' → ',REFERENCED_TABLE_SCHEMA,'.',REFERENCED_TABLE_NAME,'.',REFERENCED_COLUMN_NAME) ORDER BY ORDINAL_POSITION SEPARATOR ', '),'foreign key'
 FROM information_schema.key_column_usage WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND REFERENCED_TABLE_NAME IS NOT NULL GROUP BY CONSTRAINT_NAME ORDER BY CONSTRAINT_NAME`
		}
	}
	rows, err := c.sql.QueryContext(ctx, query, c.namespace(r), r.Object)
	if err != nil {
		return result{}, err
	}
	return scanRows(rows)
}
