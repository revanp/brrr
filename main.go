package main

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
	"golang.org/x/crypto/ssh"
)

const rowLimit = 500

type request struct {
	Edits                                                            []rowEdit
	Sort                                                             string
	Limit                                                            int
	Settings                                                         settings
	ID                                                               int
	Action, Driver, URI, Connection, Query, Database, Schema, Object string
	Offset                                                           int
}
type connection struct {
	pgConfig *pgx.ConnConfig
	pgSlots  chan struct{}
	jump     *ssh.Client
	driver   string
	sql      *sql.DB
	mongo    *mongo.Client
}
type object struct {
	Name   string `json:"name"`
	Schema string `json:"schema"`
	Kind   string `json:"kind"`
}
type result struct {
	Columns  []string `json:"columns"`
	Rows     [][]any  `json:"rows"`
	Affected *int64   `json:"affected,omitempty"`
	More     bool     `json:"more"`
}
type server struct {
	connections sync.Map
}

func main() {
	s := &server{}
	var output sync.Mutex
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 4096), 8*1024*1024)
	encoder := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var req request
		if json.Unmarshal(scanner.Bytes(), &req) != nil {
			continue
		}
		go func(req request) {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			data, err := s.handle(ctx, req)
			response := map[string]any{"id": req.ID, "data": data}
			if err != nil {
				response["error"] = err.Error()
			}
			output.Lock()
			defer output.Unlock()
			if err := encoder.Encode(response); err != nil {
				_ = encoder.Encode(map[string]any{"id": req.ID, "error": "Could not encode database result"})
			}
		}(req)
	}
}

func (c *connection) close() {
	if c.jump != nil {
		defer c.jump.Close()
	}
	if c.sql != nil {
		_ = c.sql.Close()
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if c.mongo != nil {
		_ = c.mongo.Disconnect(ctx)
	}
}

func (s *server) handle(ctx context.Context, req request) (any, error) {
	switch req.Action {
	case "test", "connect":
		timeout := req.Settings.Timeout
		if timeout < 1 || timeout > 30 {
			timeout = 10
		}
		short, cancel := context.WithTimeout(ctx, time.Duration(timeout)*time.Second)
		defer cancel()
		conn, err := open(short, req)
		if err != nil {
			return nil, err
		}
		if req.Action == "test" {
			conn.close()
			return true, nil
		}
		if previous, loaded := s.connections.Swap(req.Connection, conn); loaded {
			previous.(*connection).close()
		}
		return true, nil
	case "disconnect":
		if conn, loaded := s.connections.LoadAndDelete(req.Connection); loaded {
			conn.(*connection).close()
		}
		return true, nil
	}
	value, ok := s.connections.Load(req.Connection)
	if !ok {
		return nil, fmt.Errorf("connect to a database first")
	}
	conn := value.(*connection)
	if conn.pgConfig != nil {
		select {
		case conn.pgSlots <- struct{}{}:
			defer func(slots chan struct{}) { <-slots }(conn.pgSlots)
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		// PostgreSQL selects the database at login. Keep the shared profile immutable
		// so simultaneous queries from different tabs cannot change each other's target.
		if req.Action != "databases" && req.Database != "" && req.Database != conn.pgConfig.Database {
			config := conn.pgConfig.Copy()
			config.Database = req.Database
			db := stdlib.OpenDB(*config)
			defer db.Close()
			conn = &connection{driver: conn.driver, sql: db}
		}
	}
	switch req.Action {
	case "databases":
		if conn.mongo != nil {
			return conn.mongo.ListDatabaseNames(ctx, bson.D{})
		}
		query := "SHOW DATABASES"
		if conn.driver == "postgres" {
			query = `SELECT datname FROM pg_catalog.pg_database
                WHERE datallowconn AND NOT datistemplate
                  AND has_database_privilege(oid, 'CONNECT')
                ORDER BY (datname = current_database()) DESC, datname`
		}
		rows, err := conn.sql.QueryContext(ctx, query)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		names := []string{}
		for rows.Next() {
			var name string
			if err = rows.Scan(&name); err != nil {
				return nil, err
			}
			names = append(names, name)
		}
		return names, rows.Err()
	case "indexes", "foreignKeys", "plan", "apply", "diagram":
		if conn.mongo != nil {
			return nil, fmt.Errorf("SQL connection required")
		}
		if req.Action == "indexes" || req.Action == "foreignKeys" {
			return conn.tableMetadata(ctx, req)
		}
		if req.Action == "diagram" {
			return conn.diagram(ctx, req)
		}
		return conn.editRows(ctx, req)
	case "objects":
		return conn.objects(ctx, req.Database)
	case "preview":
		if req.Offset < 0 {
			return nil, fmt.Errorf("invalid offset")
		}
		if conn.mongo != nil {
			return conn.documents(ctx, req, bson.D{})
		}
		namespace := req.Schema
		if conn.driver == "mysql" {
			namespace = req.Database
		}
		qualified := conn.identifier(namespace) + "." + conn.identifier(req.Object)
		return conn.query(ctx, req.Database, fmt.Sprintf("SELECT * FROM %s LIMIT %d OFFSET %d", qualified, rowLimit+1, req.Offset))
	case "structure":
		if conn.mongo != nil {
			return nil, fmt.Errorf("MongoDB collections are schemaless")
		}
		schema := req.Schema
		placeholders := []string{"$1", "$2"}
		if conn.driver == "mysql" {
			schema = req.Database
			placeholders = []string{"?", "?"}
		}
		query := "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = " + placeholders[0] + " AND table_name = " + placeholders[1] + " ORDER BY ordinal_position"
		rows, err := conn.sql.QueryContext(ctx, query, schema, req.Object)
		if err != nil {
			return nil, err
		}
		return scanRows(rows)
	case "command":
		if conn.mongo == nil || req.Database == "" {
			return nil, fmt.Errorf("select a MongoDB database first")
		}
		var command bson.D
		if err := bson.UnmarshalExtJSON([]byte(req.Query), false, &command); err != nil {
			return nil, err
		}
		if len(command) == 0 {
			return nil, fmt.Errorf("enter a database command, e.g. {\"ping\":1}")
		}
		raw, err := conn.mongo.Database(req.Database).RunCommand(ctx, command).Raw()
		if err != nil {
			return nil, err
		}
		data, err := bson.MarshalExtJSON(raw, true, false)
		if err != nil {
			return nil, err
		}
		return result{Columns: []string{"Document"}, Rows: [][]any{{string(data)}}}, nil
	case "query":
		if conn.mongo != nil {
			var filter bson.D
			if err := bson.UnmarshalExtJSON([]byte(req.Query), false, &filter); err != nil {
				return nil, err
			}
			return conn.documents(ctx, req, filter)
		}
		return conn.query(ctx, req.Database, req.Query)
	default:
		return nil, fmt.Errorf("unknown operation")
	}
}

func (c *connection) identifier(name string) string {
	quote := "\""
	if c.driver == "mysql" {
		quote = "`"
	}
	return quote + strings.ReplaceAll(name, quote, quote+quote) + quote
}

func (c *connection) objects(ctx context.Context, database string) ([]object, error) {
	objects := []object{}
	if c.mongo != nil {
		specs, err := c.mongo.Database(database).ListCollectionSpecifications(ctx, bson.D{})
		if err != nil {
			return nil, err
		}
		for _, spec := range specs {
			objects = append(objects, object{Name: spec.Name, Kind: spec.Type})
		}
		return objects, nil
	}
	query := "SELECT table_name, table_schema, table_type FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY table_schema, table_name"
	var args []any
	if c.driver == "mysql" {
		query = "SELECT table_name, table_schema, table_type FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name"
		args = append(args, database)
	}
	rows, err := c.sql.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item object
		if err = rows.Scan(&item.Name, &item.Schema, &item.Kind); err != nil {
			return nil, err
		}
		objects = append(objects, item)
	}
	return objects, rows.Err()
}

func (c *connection) query(ctx context.Context, database, query string) (result, error) {
	if c.driver == "mysql" && database != "" {
		session, err := c.sql.Conn(ctx)
		if err != nil {
			return result{}, err
		}
		defer session.Close()
		if _, err = session.ExecContext(ctx, "USE "+c.identifier(database)); err != nil {
			return result{}, err
		}
		rows, err := session.QueryContext(ctx, query)
		if err != nil {
			return result{}, err
		}
		return scanRows(rows)
	}
	if c.driver == "postgres" {
		// The pgx command tag exposes affected rows for statements without a result set.
		session, err := c.sql.Conn(ctx)
		if err != nil {
			return result{}, err
		}
		defer session.Close()
		return postgresQuery(ctx, session, query)
	}
	rows, err := c.sql.QueryContext(ctx, query)
	if err != nil {
		return result{}, err
	}
	return scanRows(rows)
}

func scanRows(rows *sql.Rows) (result, error) {
	defer rows.Close()
	columns, err := rows.Columns()
	out := result{Columns: columns, Rows: [][]any{}}
	if err != nil {
		return out, err
	}
	for rows.Next() {
		if len(out.Rows) >= rowLimit {
			out.More = true
			break
		}
		values := make([]any, len(columns))
		pointers := make([]any, len(columns))
		for i := range pointers {
			pointers[i] = &values[i]
		}
		if err = rows.Scan(pointers...); err != nil {
			return out, err
		}
		for i, value := range values {
			switch v := value.(type) {
			case []byte:
				values[i] = string(v)
			case int64:
				values[i] = fmt.Sprint(v)
			}
		}
		out.Rows = append(out.Rows, values)
	}
	if err = rows.Close(); err != nil {
		return out, err
	}
	return out, rows.Err()
}

func (c *connection) documents(ctx context.Context, req request, filter bson.D) (result, error) {
	out := result{Columns: []string{"Document"}, Rows: [][]any{}}
	if req.Database == "" || req.Object == "" {
		return out, fmt.Errorf("select a MongoDB collection first")
	}
	limit := req.Limit
	if limit <= 0 || limit > rowLimit {
		limit = rowLimit
	}
	opts := options.Find().SetLimit(int64(limit + 1)).SetSkip(int64(req.Offset))
	if req.Sort != "" {
		var sort bson.D
		if err := bson.UnmarshalExtJSON([]byte(req.Sort), false, &sort); err != nil {
			return out, err
		}
		opts.SetSort(sort)
	}
	cursor, err := c.mongo.Database(req.Database).Collection(req.Object).Find(ctx, filter, opts)
	if err != nil {
		return out, err
	}
	defer cursor.Close(ctx)
	for cursor.Next(ctx) {
		if len(out.Rows) >= limit {
			out.More = true
			break
		}
		var document bson.D
		if err = cursor.Decode(&document); err != nil {
			return out, err
		}
		value, err := bson.MarshalExtJSON(document, true, false)
		if err != nil {
			return out, err
		}
		out.Rows = append(out.Rows, []any{string(value)})
	}
	return out, cursor.Err()
}

func postgresQuery(ctx context.Context, session *sql.Conn, query string) (result, error) {
	out := result{Columns: []string{}, Rows: [][]any{}}
	err := session.Raw(func(driverConn any) error {
		rows, err := driverConn.(*stdlib.Conn).Conn().Query(ctx, query, pgx.QueryExecModeExec)
		if err != nil {
			return err
		}
		defer rows.Close()
		for _, field := range rows.FieldDescriptions() {
			out.Columns = append(out.Columns, field.Name)
		}
		for rows.Next() {
			if len(out.Rows) >= rowLimit {
				out.More = true
				break
			}
			raw := rows.RawValues()
			values := make([]any, len(raw))
			for i, value := range raw {
				if value != nil {
					values[i] = string(value)
				}
			}
			out.Rows = append(out.Rows, values)
		}
		rows.Close()
		if len(out.Columns) == 0 {
			affected := rows.CommandTag().RowsAffected()
			out.Affected = &affected
		}
		return rows.Err()
	})
	return out, err
}
