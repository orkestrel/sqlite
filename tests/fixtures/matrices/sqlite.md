# SQLite

What observable connection state, transaction status, and operation result follow from `SQLiteDatabase` lifecycle, transaction, savepoint, and error-handling calls across `disconnected`, `connected`, and `transacting` states.

## Reading

- Every row matches when `from` and `event` match the evaluated subject.
- Every active row concludes `to`, `connected`, `transacting`, and `result`.
- All active rows carry `state` as `holds` with an empty `today` column.

## Axes

| column      | part      | from                                                           |
| ----------- | --------- | -------------------------------------------------------------- |
| from        | condition | Current `SQLiteDatabase` lifecycle state                       |
| event       | condition | Database, transaction, savepoint, or fault-producing operation |
| to          | outcome   | Resulting `SQLiteDatabase` lifecycle state                     |
| connected   | outcome   | Whether `db.connected` holds after the event (`yes` or `no`)   |
| transacting | outcome   | Whether `db.transacting` holds after the event (`yes` or `no`) |
| result      | outcome   | Operation outcome (`ok`, `scopeError`, or `SQLiteError` code)  |

## Transitions

| id        | from         | event             | to           | connected | transacting | result     | why                                                                                      | state | today |
| --------- | ------------ | ----------------- | ------------ | --------- | ----------- | ---------- | ---------------------------------------------------------------------------------------- | ----- | ----- |
| sqlite-1  | disconnected | connect           | connected    | yes       | no          | ok         | Calling connect from disconnected opens the native handle.                               | holds |       |
| sqlite-2  | disconnected | close             | disconnected | no        | no          | ok         | Calling close while disconnected stays disconnected idempotently.                        | holds |       |
| sqlite-3  | disconnected | begin             | disconnected | no        | no          | CLOSED     | Calling begin while disconnected fails at the connection gate.                           | holds |       |
| sqlite-4  | disconnected | commit            | disconnected | no        | no          | CLOSED     | Calling commit while disconnected fails at the connection gate.                          | holds |       |
| sqlite-5  | disconnected | rollback          | disconnected | no        | no          | CLOSED     | Calling rollback while disconnected fails at the connection gate.                        | holds |       |
| sqlite-6  | disconnected | transactCommit    | disconnected | no        | no          | CLOSED     | Calling transact while disconnected fails at the connection gate.                        | holds |       |
| sqlite-7  | disconnected | transactThrow     | disconnected | no        | no          | CLOSED     | Calling throwing transact while disconnected fails at the connection gate.               | holds |       |
| sqlite-8  | disconnected | transactAsync     | disconnected | no        | no          | CLOSED     | Calling async transact while disconnected fails at the connection gate.                  | holds |       |
| sqlite-9  | disconnected | savepointCommit   | disconnected | no        | no          | CLOSED     | Executing a savepoint while disconnected fails at the connection gate.                   | holds |       |
| sqlite-10 | disconnected | savepointRollback | disconnected | no        | no          | CLOSED     | Reverting a savepoint while disconnected fails at the connection gate.                   | holds |       |
| sqlite-11 | disconnected | constraintError   | disconnected | no        | no          | CLOSED     | Preparing a constraint write while disconnected fails at the connection gate.            | holds |       |
| sqlite-12 | disconnected | invalidPragma     | disconnected | no        | no          | INVALID    | Calling an invalid pragma while disconnected still rejects syntax first.                 | holds |       |
| sqlite-13 | disconnected | busyError         | disconnected | no        | no          | CLOSED     | Executing a contended write while disconnected fails at the connection gate.             | holds |       |
| sqlite-14 | disconnected | executeWrite      | disconnected | no        | no          | CLOSED     | Preparing a write while disconnected fails at the connection gate.                       | holds |       |
| sqlite-15 | connected    | connect           | connected    | yes       | no          | ok         | Calling connect while connected is an idempotent no-op.                                  | holds |       |
| sqlite-16 | connected    | close             | disconnected | no        | no          | ok         | Calling close while connected releases the handle to disconnected.                       | holds |       |
| sqlite-17 | connected    | begin             | transacting  | yes       | yes         | ok         | Calling begin while connected enters transacting.                                        | holds |       |
| sqlite-18 | connected    | commit            | connected    | yes       | no          | UNKNOWN    | Calling commit outside a transaction surfaces a native fault.                            | holds |       |
| sqlite-19 | connected    | rollback          | connected    | yes       | no          | UNKNOWN    | Calling rollback outside a transaction surfaces a native fault.                          | holds |       |
| sqlite-20 | connected    | transactCommit    | connected    | yes       | no          | ok         | Running a synchronous transact scope while connected completes and returns to connected. | holds |       |
| sqlite-21 | connected    | transactThrow     | connected    | yes       | no          | scopeError | Throwing inside transact while connected reverts writes and rethrows the scope error.    | holds |       |
| sqlite-22 | connected    | transactAsync     | connected    | yes       | no          | INVALID    | Returning a promise from transact while connected reverts and throws INVALID.            | holds |       |
| sqlite-23 | connected    | savepointCommit   | connected    | yes       | no          | ok         | Releasing an autocommit savepoint while connected persists writes to connected.          | holds |       |
| sqlite-24 | connected    | savepointRollback | connected    | yes       | no          | ok         | Undoing and releasing an autocommit savepoint while connected returns to connected.      | holds |       |
| sqlite-25 | connected    | constraintError   | connected    | yes       | no          | CONSTRAINT | A duplicate primary key constraint fault while connected stays connected.                | holds |       |
| sqlite-26 | connected    | invalidPragma     | connected    | yes       | no          | INVALID    | Calling an invalid pragma while connected rejects before SQL and stays connected.        | holds |       |
| sqlite-27 | connected    | busyError         | connected    | yes       | no          | BUSY       | Contending against a held file lock while connected throws busy and stays connected.     | holds |       |
| sqlite-28 | connected    | executeWrite      | connected    | yes       | no          | ok         | Executing a valid write while connected succeeds and remains connected.                  | holds |       |
| sqlite-29 | transacting  | connect           | transacting  | yes       | yes         | ok         | Calling connect while transacting is idempotent and keeps the transaction open.          | holds |       |
| sqlite-30 | transacting  | close             | disconnected | no        | no          | ok         | Calling close while transacting releases the handle and clears transacting.              | holds |       |
| sqlite-31 | transacting  | begin             | transacting  | yes       | yes         | UNKNOWN    | Calling nested begin while transacting throws a native fault and stays transacting.      | holds |       |
| sqlite-32 | transacting  | commit            | connected    | yes       | no          | ok         | Calling commit while transacting finalizes the open transaction to connected.            | holds |       |
| sqlite-33 | transacting  | rollback          | connected    | yes       | no          | ok         | Calling rollback while transacting aborts the open transaction to connected.             | holds |       |
| sqlite-34 | transacting  | transactCommit    | transacting  | yes       | yes         | UNKNOWN    | Calling nested transact while transacting fails on begin and stays transacting.          | holds |       |
| sqlite-35 | transacting  | transactThrow     | transacting  | yes       | yes         | UNKNOWN    | Calling throwing transact while transacting fails on begin and stays transacting.        | holds |       |
| sqlite-36 | transacting  | transactAsync     | transacting  | yes       | yes         | UNKNOWN    | Calling async transact while transacting fails on begin and stays transacting.           | holds |       |
| sqlite-37 | transacting  | savepointCommit   | transacting  | yes       | yes         | ok         | Releasing a nested savepoint while transacting keeps the outer transaction open.         | holds |       |
| sqlite-38 | transacting  | savepointRollback | transacting  | yes       | yes         | ok         | Undoing a nested savepoint while transacting discards inner writes inside outer scope.   | holds |       |
| sqlite-39 | transacting  | constraintError   | transacting  | yes       | yes         | CONSTRAINT | A duplicate primary key constraint fault while transacting leaves transacting open.      | holds |       |
| sqlite-40 | transacting  | invalidPragma     | transacting  | yes       | yes         | INVALID    | Calling an invalid pragma while transacting rejects before SQL and stays transacting.    | holds |       |
| sqlite-41 | transacting  | busyError         | transacting  | yes       | yes         | BUSY       | Contending against a held file lock while transacting throws busy and stays open.        | holds |       |
| sqlite-42 | transacting  | executeWrite      | transacting  | yes       | yes         | ok         | Executing a valid write while transacting succeeds inside the open transaction.          | holds |       |
