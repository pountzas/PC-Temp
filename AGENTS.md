# AGENTS

## Testing

When you rewrite a test to satisfy `testing-library/no-node-access` or a similar lint rule, keep every original assertion. Scope queries with `within(parent)` instead of switching to a global `screen` query or dropping a parent, class, or attachment check.