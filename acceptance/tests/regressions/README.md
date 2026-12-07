# Regression specs

Every bug fix adds a spec here named `bug-<issue>.spec.ts` that fails before
the fix and passes after it. Start the file with a comment linking the issue
and describing the user-visible failure. Use the shared fixtures
(`../support/fixtures`); add `@smoke` only if the bug took the site down.
