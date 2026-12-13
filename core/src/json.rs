//! Helpers for working with the telemetry stream as JSON. CIG hasn't
//! documented the schema and it changes between patches, so lookups try the
//! known path first and fall back to searching the tree for the key.

use serde_json::Value;

/// Merge `patch` into `base`. Objects merge key by key; anything else replaces.
pub fn deep_merge(base: &mut Value, patch: &Value) {
    match (base, patch) {
        (Value::Object(b), Value::Object(p)) => {
            for (k, v) in p {
                match b.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => deep_merge(existing, v),
                    _ => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, p) => *b = p.clone(),
    }
}

pub fn get_path<'a>(v: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut cur = v;
    for p in path {
        cur = cur.get(*p)?;
    }
    Some(cur)
}

/// Breadth-first search for the first object key named `key`.
pub fn find_key<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    let mut queue = std::collections::VecDeque::new();
    queue.push_back(v);
    while let Some(cur) = queue.pop_front() {
        match cur {
            Value::Object(map) => {
                if let Some(found) = map.get(key) {
                    return Some(found);
                }
                queue.extend(map.values());
            }
            Value::Array(arr) => queue.extend(arr.iter()),
            _ => {}
        }
    }
    None
}

/// Known path first, then a search by the last key.
pub fn lookup<'a>(v: &'a Value, path: &[&str]) -> Option<&'a Value> {
    get_path(v, path).or_else(|| find_key(v, path.last()?))
}

/// int64 values arrive as JSON strings (proto3 JSON mapping), so accept both.
pub fn as_i64(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Turn a string or a name-like message ({displayName, name, id}) into text.
pub fn as_label(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Object(m) => ["displayName", "name", "id"]
            .iter()
            .find_map(|k| m.get(*k).and_then(as_label)),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn merge_and_lookup() {
        let mut base = json!({"actor": {"state": {"uecBalance": "100", "playerName": "Me"}}});
        deep_merge(&mut base, &json!({"actor": {"state": {"uecBalance": "250"}}}));
        assert_eq!(as_i64(lookup(&base, &["actor", "state", "uecBalance"]).unwrap()), Some(250));
        assert_eq!(lookup(&base, &["x", "playerName"]).unwrap(), "Me");
        assert_eq!(as_label(&json!({"id": "a", "displayName": "Lorville"})).unwrap(), "Lorville");
    }
}
