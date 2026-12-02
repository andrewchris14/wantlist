CREATE TABLE category_order (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL CHECK(revision>=1),
  ids_json TEXT NOT NULL CHECK(json_valid(ids_json) AND json_type(ids_json)='array')
);

INSERT INTO category_order
SELECT 1,1,json_group_array(id)
FROM (SELECT id FROM categories WHERE deleted_at IS NULL ORDER BY historical DESC,rowid);
