MATCH path=(job:TaskEntry {kind:'job'})-[:INVOKES*2..10]->(:TaskEntry {kind:'task'})
RETURN job.file AS workflow, job.name AS job,
       [entry IN nodes(path) | {kind:entry.kind, name:entry.name, file:entry.file, line:entry.line}] AS path
ORDER BY workflow, job, size(path)
