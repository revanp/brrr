package main

import (
	"reflect"
	"testing"
)

func TestPlanEdit(t *testing.T) {
	c := connection{driver: "postgres"}
	r := request{Schema: "public", Object: `a"b`}
	change := rowEdit{Before: map[string]any{"id": "3", "name": nil}, Values: map[string]any{"name": "O'Reilly"}}
	s, err := c.planEdit(r, change, []string{"id"})
	if err != nil || s.query != `UPDATE "public"."a""b" SET "name" = $1 WHERE "id" = $2 AND "name" IS NULL` || !reflect.DeepEqual(s.args, []any{"O'Reilly", "3"}) {
		t.Fatalf("%+v %v", s, err)
	}
	for _, keys := range [][]string{nil, {"id", "tenant"}} {
		if _, err := c.planEdit(r, change, keys); err == nil {
			t.Fatalf("missing primary key accepted: %v", keys)
		}
	}
}
func TestInsert(t *testing.T) {
	c := connection{driver: "mysql"}
	r := request{Database: "store", Object: "items"}
	s, err := c.planEdit(r, rowEdit{Values: map[string]any{"name": "book", "id": "1"}}, nil)
	if err != nil || s.query != "INSERT INTO `store`.`items` (`id`, `name`) VALUES (?, ?)" || !reflect.DeepEqual(s.args, []any{"1", "book"}) {
		t.Fatalf("%+v %v", s, err)
	}
	if _, err := c.planEdit(r, rowEdit{}, nil); err == nil {
		t.Fatal("empty insert accepted")
	}
}
