// Server-test setup — node-only helpers, loaded after `setup.ts` for the node
// `src:server` test project.

import type { SQLiteDatabaseInterface } from '@src/server'
import type { Matrix, MatrixCase, StateScenario, StateTransition } from '@orkestrel/test'
import type { StatementSync } from 'node:sqlite'
import {
	appendMatrixConflict,
	dropMatrixRow,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
	resolveRoot,
} from '@orkestrel/test'
import { createScratch, readMatrix } from '@orkestrel/test/server'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createSQLiteDatabase, isSQLiteError } from '@src/server'

/** Creates a connected in-memory database with an empty users table. */
export function createTestDatabase(): SQLiteDatabaseInterface {
	const db = createSQLiteDatabase()
	db.connect()
	db.execute('CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, age INTEGER)')
	return db
}

// Run `action`, returning a thrown `SQLiteError`'s `code` (or a sentinel) — so an
// error code is asserted unconditionally, never inside a conditional `expect`.
// Shared by the SQLite wrapper tests that branch on a fault's code.
export function sqliteErrorCode(action: () => unknown): string {
	try {
		action()
		return 'NO_THROW'
	} catch (error) {
		return isSQLiteError(error) ? error.code : 'NOT_SQLITE_ERROR'
	}
}

/** Pairs one pragma input with the label a case title names it by. */
export interface PragmaCase<T> {
	readonly label: string
	readonly input: T
}

/**
 * Lists pragma names outside the name syntax, each a form that carries more than one bare name
 * into `PRAGMA` text.
 */
export const REFUSED_PRAGMA_NAMES: ReadonlyArray<PragmaCase<string>> = Object.freeze([
	{ label: 'an empty name', input: '' },
	{ label: 'a chained statement', input: 'user_version; CREATE TABLE intruders (id INTEGER)' },
	{ label: 'an assignment inside the name', input: 'user_version = 9' },
	{ label: 'a schema-qualified name', input: 'main.user_version' },
	{ label: 'a function-argument form', input: 'table_info(users)' },
	{ label: 'a quoted name', input: '"user_version"' },
	{ label: 'a leading space', input: ' user_version' },
	{ label: 'a trailing space', input: 'user_version ' },
	{ label: 'a trailing newline', input: 'user_version\n' },
	{ label: 'a lone equals sign', input: 'user_version=9' },
	{ label: 'a lone semicolon', input: 'user_version;' },
	{ label: 'a lone hyphen', input: 'user_version-' },
	{ label: 'a NUL character', input: 'user_version\u0000' },
	{ label: 'a leading digit', input: '2user_version' },
	{ label: 'a non-ASCII letter', input: 'üser_version' },
])

/**
 * Lists pragma values outside the value syntax: neither a 32-bit signed integer nor a keyword of ASCII
 * letters and underscores.
 */
export const REFUSED_PRAGMA_VALUES: ReadonlyArray<PragmaCase<string | number>> = Object.freeze([
	{ label: 'a chained pragma', input: 'WAL; PRAGMA case_sensitive_like = ON' },
	{ label: 'a chained statement', input: '0; CREATE TABLE intruders (id INTEGER)' },
	{ label: 'a lone semicolon', input: 'WAL;' },
	{ label: 'a lone equals sign', input: 'a=b' },
	{ label: 'a comment opener', input: 'WAL/*' },
	{ label: 'a trailing space', input: 'WAL ' },
	{ label: 'a trailing newline', input: 'WAL\n' },
	{ label: 'a quoted literal', input: "'WAL'" },
	{ label: 'an empty string', input: '' },
	{ label: 'a numeric string', input: '7' },
	{ label: 'a keyword with a digit', input: 'WAL2' },
	{ label: 'NaN', input: Number.NaN },
	{ label: 'positive infinity', input: Number.POSITIVE_INFINITY },
	{ label: 'negative infinity', input: Number.NEGATIVE_INFINITY },
	{ label: 'an exponent-form number', input: 1e21 },
	{ label: 'a positive fraction', input: 1.5 },
	{ label: 'a negative fraction', input: -0.5 },
	{ label: 'the smallest positive number', input: Number.MIN_VALUE },
	{ label: 'the first unsafe integer', input: 2 ** 53 },
	{ label: 'the first unsafe negative integer', input: -(2 ** 53) },
	{ label: 'one past the largest 32-bit integer', input: 2147483648 },
	{ label: 'one past the smallest 32-bit integer', input: -2147483649 },
	{ label: 'a 40-bit integer', input: 2 ** 40 },
	{ label: 'the largest number', input: Number.MAX_VALUE },
])

/** Lists pragma names inside the name syntax, an underscore opening and a digit included. */
export const ADMITTED_PRAGMA_NAMES: readonly string[] = Object.freeze([
	'user_version',
	'journal_mode',
	'Journal_Mode',
	'_hidden',
	'a1',
	'Z',
])

/** Lists pragma values inside the value syntax: keywords and 32-bit signed integers, both ends included. */
export const ADMITTED_PRAGMA_VALUES: ReadonlyArray<string | number> = Object.freeze([
	'WAL',
	'memory',
	'snake_case',
	'_',
	0,
	-0,
	7,
	-2000,
	2147483647,
	-2147483648,
])

/** Lists inputs that are neither a string nor a number, each refused by both pragma guards. */
export const UNTYPED_PRAGMA_INPUTS: readonly unknown[] = Object.freeze([
	undefined,
	null,
	true,
	false,
	7n,
	Symbol('journal_mode'),
	{},
	[],
	['WAL'],
	Object('WAL'),
	Object(7),
	new Date(0),
])

/**
 * Seeds the deterministic users into an open `users` table.
 *
 * @remarks
 * Prerequisite: `database` is connected and carries
 * `users (id TEXT PRIMARY KEY, name TEXT, age INTEGER)`. The rows are `u1`/`Ada`/`36`,
 * `u2`/`Lin`/`29`, and `u3`/`Max`/`41`, in that order, so a read test can assert an
 * exact ordered result.
 *
 * @param database - The connected database to seed
 */
export function seedUsers(database: SQLiteDatabaseInterface): void {
	const insert = database.prepare('INSERT INTO users VALUES (?, ?, ?)')
	insert.execute(['u1', 'Ada', 36])
	insert.execute(['u2', 'Lin', 29])
	insert.execute(['u3', 'Max', 41])
}

/**
 * Captures the raw native `node:sqlite` error a duplicate primary key throws.
 *
 * @remarks
 * Drives `node:sqlite` directly, on a private in-memory database, so the returned
 * value carries the genuine native shape (`errcode` set) that the wrapper's own
 * boundary mapping is measured against. Going through the wrapper would return an
 * already-mapped `SQLiteError` instead.
 *
 * @returns The thrown native error, or `undefined` when the duplicate insert succeeded
 */
export function captureNativeConstraintError(): unknown {
	const database = new DatabaseSync(':memory:')
	database.exec('CREATE TABLE t (id TEXT PRIMARY KEY)')
	database.prepare('INSERT INTO t VALUES (?)').run('dup')
	try {
		database.prepare('INSERT INTO t VALUES (?)').run('dup')
		return undefined
	} catch (error) {
		return error
	} finally {
		database.close()
	}
}

/**
 * Locks a database file by holding an uncommitted `BEGIN IMMEDIATE` transaction on it.
 *
 * @remarks
 * Opens a native connection on `path`, creates the table `t (id INTEGER)` when the
 * file does not already carry it, opens an immediate transaction, and writes one row —
 * so a second connection to the same file meets a real write lock. The caller owns the
 * returned handle and releases the lock with `exec('ROLLBACK')` followed by `close()`.
 *
 * @param path - The database file path to lock
 * @returns The native holder connection, with its transaction still open
 */
export function lockDatabase(path: string): DatabaseSync {
	const holder = new DatabaseSync(path)
	holder.exec('CREATE TABLE IF NOT EXISTS t (id INTEGER)')
	holder.exec('BEGIN IMMEDIATE')
	holder.prepare('INSERT INTO t VALUES (?)').run(1)
	return holder
}

/**
 * Captures the raw native `node:sqlite` error a write to a locked database throws.
 *
 * @remarks
 * Holds the lock with {@link lockDatabase} and writes from a second native connection
 * whose busy timeout is 50 ms, so the lock fault surfaces promptly and carries the
 * genuine native `errcode` the wrapper's boundary mapping is measured against. Both
 * connections are released before the error is returned.
 *
 * @param path - The database file path to contend for
 * @returns The thrown native error, or `undefined` when the contending write succeeded
 */
export function captureNativeBusyError(path: string): unknown {
	const holder = lockDatabase(path)
	const contender = new DatabaseSync(path, { timeout: 50 })
	try {
		contender.prepare('INSERT INTO t VALUES (?)').run(2)
		return undefined
	} catch (error) {
		return error
	} finally {
		contender.close()
		holder.exec('ROLLBACK')
		holder.close()
	}
}

/** Names the observable lifecycle states of a `SQLiteDatabase` connection. */
export type SQLiteLifecycleState = 'disconnected' | 'connected' | 'transacting'

/** Names the database, transaction, savepoint, and error-path events driven in the matrix. */
export type SQLiteLifecycleEvent =
	| 'connect'
	| 'close'
	| 'begin'
	| 'commit'
	| 'rollback'
	| 'transactCommit'
	| 'transactThrow'
	| 'transactAsync'
	| 'savepointCommit'
	| 'savepointRollback'
	| 'constraintError'
	| 'invalidPragma'
	| 'busyError'
	| 'executeWrite'

/** Names the observable outcome code produced by a `SQLiteDatabase` matrix event. */
export type SQLiteMatrixResult =
	| 'ok'
	| 'CLOSED'
	| 'UNKNOWN'
	| 'INVALID'
	| 'CONSTRAINT'
	| 'BUSY'
	| 'scopeError'

/** Describes one concrete `(from, event, storage)` execution against `SQLiteDatabase`. */
export interface SQLiteCaseSpec {
	readonly label: string
	readonly from: SQLiteLifecycleState
	readonly event: SQLiteLifecycleEvent
	readonly storage: 'memory' | 'file'
}

/** Holds a real `SQLiteDatabase` instance and optional lock holder for a `StateScenario`. */
export interface SQLiteScenarioContext {
	readonly db: SQLiteDatabaseInterface
	readonly path: string
	readonly destroy: () => void
}

/** Lists all declared `SQLiteDatabase` lifecycle states in catalog order. */
export const SQLITE_MATRIX_STATES: readonly SQLiteLifecycleState[] = Object.freeze([
	'disconnected',
	'connected',
	'transacting',
])

/** Lists all declared `SQLiteDatabase` matrix events in catalog order. */
export const SQLITE_MATRIX_EVENTS: readonly SQLiteLifecycleEvent[] = Object.freeze([
	'connect',
	'close',
	'begin',
	'commit',
	'rollback',
	'transactCommit',
	'transactThrow',
	'transactAsync',
	'savepointCommit',
	'savepointRollback',
	'constraintError',
	'invalidPragma',
	'busyError',
	'executeWrite',
])

/** Lists initial `SQLiteDatabase` lifecycle states for reachability analysis. */
export const SQLITE_MATRIX_INITIAL: readonly SQLiteLifecycleState[] = Object.freeze([
	'disconnected',
])

/** Lists prose concepts in `why` cells and the condition columns that ground them. */
export const SQLITE_MATRIX_SPOKEN: ReadonlyArray<
	readonly [pattern: RegExp, fields: readonly string[]]
> = Object.freeze([
	[/\bdisconnected\b/iu, ['from', 'event']],
	[/\btransact(?:ing|ion)?\b/iu, ['from', 'event']],
	[/\bsavepoint\b/iu, ['event']],
	[/\bpragma\b/iu, ['event']],
	[/\bconstraint\b/iu, ['event']],
	[/\bbusy\b/iu, ['event']],
	[/\bclose\b/iu, ['event']],
])

/** Lists all `(from, event)` cases plus file-backed executions across real `node:sqlite`. */
export const SQLITE_CASE_SPECS: readonly SQLiteCaseSpec[] = Object.freeze([
	...SQLITE_MATRIX_STATES.flatMap((from) =>
		SQLITE_MATRIX_EVENTS.map((event): SQLiteCaseSpec => ({
			label: `${from} + ${event} (${event === 'busyError' ? 'file' : 'memory'})`,
			from,
			event,
			storage: event === 'busyError' ? 'file' : 'memory',
		})),
	),
	{
		label: 'connected + begin (file)',
		from: 'connected',
		event: 'begin',
		storage: 'file',
	},
	{
		label: 'transacting + savepointCommit (file)',
		from: 'transacting',
		event: 'savepointCommit',
		storage: 'file',
	},
	{
		label: 'transacting + savepointRollback (file)',
		from: 'transacting',
		event: 'savepointRollback',
		storage: 'file',
	},
	{
		label: 'transacting + commit (file)',
		from: 'transacting',
		event: 'commit',
		storage: 'file',
	},
	{
		label: 'transacting + rollback (file)',
		from: 'transacting',
		event: 'rollback',
		storage: 'file',
	},
	{
		label: 'transacting + close (file)',
		from: 'transacting',
		event: 'close',
		storage: 'file',
	},
])

/** Resolves the absolute directory containing the package's Markdown decision matrices. */
export function resolveSQLiteMatrixDirectory(): string {
	const root = fileURLToPath(resolveRoot(import.meta))
	return join(root, 'tests', 'fixtures', 'matrices')
}

/** Reads and parses the `sqlite` Markdown decision matrix from `tests/fixtures/matrices/`. */
export function readSQLiteMatrix(): Matrix {
	return readMatrix(resolveSQLiteMatrixDirectory(), 'sqlite')
}

/** Opens and seeds a real `SQLiteDatabase` in the requested lifecycle state. */
export function arrangeSQLiteDatabase(
	db: SQLiteDatabaseInterface,
	from: SQLiteLifecycleState,
	seed: boolean,
): void {
	if (from === 'disconnected') return
	db.connect()
	if (seed) {
		db.execute('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY)')
		db.prepare('INSERT OR IGNORE INTO items VALUES (?)').execute(['seed'])
	}
	if (from === 'transacting') {
		db.begin()
	}
}

/** Derives the observable lifecycle state of a `SQLiteDatabase` from its public getters. */
export function readSQLiteLifecycleState(db: SQLiteDatabaseInterface): SQLiteLifecycleState {
	if (!db.connected) return 'disconnected'
	return db.transacting ? 'transacting' : 'connected'
}

/** Executes one matrix event against a real `SQLiteDatabase` and returns its outcome label. */
export function applySQLiteMatrixEvent(
	db: SQLiteDatabaseInterface,
	event: SQLiteLifecycleEvent,
	path: string,
): SQLiteMatrixResult {
	const scopeSentinel = new Error('scope aborted')
	const holder = event === 'busyError' && db.connected ? lockDatabase(path) : undefined
	try {
		if (event === 'connect') {
			db.connect()
			return 'ok'
		}
		if (event === 'close') {
			db.close()
			return 'ok'
		}
		if (event === 'begin') {
			db.begin()
			return 'ok'
		}
		if (event === 'commit') {
			db.commit()
			return 'ok'
		}
		if (event === 'rollback') {
			db.rollback()
			return 'ok'
		}
		if (event === 'transactCommit') {
			db.transact(() => {
				db.prepare('INSERT INTO items VALUES (?)').execute(['tx-ok'])
			})
			return 'ok'
		}
		if (event === 'transactThrow') {
			db.transact(() => {
				db.prepare('INSERT INTO items VALUES (?)').execute(['tx-throw'])
				throw scopeSentinel
			})
			return 'ok'
		}
		if (event === 'transactAsync') {
			db.transact(async () => {
				await Promise.resolve()
			})
			return 'ok'
		}
		if (event === 'savepointCommit') {
			db.execute('SAVEPOINT sp1')
			db.prepare('INSERT INTO items VALUES (?)').execute(['sp-commit'])
			db.execute('RELEASE sp1')
			return 'ok'
		}
		if (event === 'savepointRollback') {
			db.execute('SAVEPOINT sp1')
			db.prepare('INSERT INTO items VALUES (?)').execute(['sp-rollback'])
			db.execute('ROLLBACK TO sp1')
			db.execute('RELEASE sp1')
			return 'ok'
		}
		if (event === 'constraintError') {
			db.prepare('INSERT INTO items VALUES (?)').execute(['seed'])
			return 'ok'
		}
		if (event === 'invalidPragma') {
			db.pragma('bad;name')
			return 'ok'
		}
		if (event === 'busyError') {
			db.execute('INSERT INTO t VALUES (2)')
			return 'ok'
		}
		db.prepare('INSERT INTO items VALUES (?)').execute(['write-ok'])
		return 'ok'
	} catch (error) {
		if (error === scopeSentinel) return 'scopeError'
		if (isSQLiteError(error)) return error.code
		throw error
	} finally {
		if (holder !== undefined) {
			holder.exec('ROLLBACK')
			holder.close()
		}
	}
}

/** Measures one real `MatrixCase` by executing a `SQLiteCaseSpec` against `node:sqlite`. */
export function observeSQLiteCase(spec: SQLiteCaseSpec, scratchPath: string): MatrixCase {
	const filePath = join(
		scratchPath,
		`${spec.from}-${spec.event}-${spec.storage}.db`.replaceAll(/[^a-zA-Z0-9._-]/gu, '_'),
	)
	const targetPath = spec.storage === 'file' ? filePath : ':memory:'
	const db = createSQLiteDatabase({ path: targetPath, timeout: 10 })
	arrangeSQLiteDatabase(db, spec.from, spec.event !== 'busyError')
	const result = applySQLiteMatrixEvent(db, spec.event, filePath)
	const to = readSQLiteLifecycleState(db)
	const connected = db.connected ? 'yes' : 'no'
	const transacting = db.transacting ? 'yes' : 'no'
	db.close()

	return {
		label: spec.label,
		subject: { from: spec.from, event: spec.event },
		observed: { to, connected, transacting, result },
	}
}

/** Runs all `SQLITE_CASE_SPECS` against real `:memory:` and scratch file databases. */
export function collectSQLiteCases(): readonly MatrixCase[] {
	const scratch = createScratch({ prefix: 'sqlite-matrix-cases-' })
	try {
		return SQLITE_CASE_SPECS.map((spec) => observeSQLiteCase(spec, scratch.path))
	} finally {
		scratch.destroy()
	}
}

/** Creates a fresh scratch-backed `SQLiteScenarioContext` for `executeScenarios`. */
export function createSQLiteScenarioContext(
	scenario: StateScenario<SQLiteLifecycleState, SQLiteLifecycleEvent, SQLiteScenarioContext>,
): SQLiteScenarioContext {
	const scratch = createScratch({ prefix: 'sqlite-scenario-' })
	const useFile =
		scenario.transition.name.includes('file') || scenario.transition.event === 'busyError'
	const path = useFile ? join(scratch.path, 'scenario.db') : ':memory:'
	const db = createSQLiteDatabase({ path, timeout: 10 })
	return {
		db,
		path,
		destroy: () => {
			db.close()
			scratch.destroy()
		},
	}
}

/** Builds sequential `StateScenario` rows verifying `SQLiteDatabase` lifecycle and savepoint semantics. */
export function buildSQLiteScenarios(): ReadonlyArray<
	StateScenario<SQLiteLifecycleState, SQLiteLifecycleEvent, SQLiteScenarioContext>
> {
	const specs: ReadonlyArray<{
		readonly transition: StateTransition<SQLiteLifecycleState, SQLiteLifecycleEvent>
		readonly expectedResult: SQLiteMatrixResult
	}> = [
		{
			transition: {
				name: 'disconnected connects to connected',
				from: 'disconnected',
				event: 'connect',
				to: 'connected',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'disconnected file connects to connected',
				from: 'disconnected',
				event: 'connect',
				to: 'connected',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'disconnected refuses begin with CLOSED',
				from: 'disconnected',
				event: 'begin',
				to: 'disconnected',
			},
			expectedResult: 'CLOSED',
		},
		{
			transition: {
				name: 'connected begins into transacting',
				from: 'connected',
				event: 'begin',
				to: 'transacting',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'transacting commits back to connected',
				from: 'transacting',
				event: 'commit',
				to: 'connected',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'transacting rolls back to connected',
				from: 'transacting',
				event: 'rollback',
				to: 'connected',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'transacting file savepointCommit keeps outer transaction',
				from: 'transacting',
				event: 'savepointCommit',
				to: 'transacting',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'transacting file savepointRollback keeps outer transaction',
				from: 'transacting',
				event: 'savepointRollback',
				to: 'transacting',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'transacting rejects nested begin with UNKNOWN',
				from: 'transacting',
				event: 'begin',
				to: 'transacting',
			},
			expectedResult: 'UNKNOWN',
		},
		{
			transition: {
				name: 'transacting closes directly to disconnected',
				from: 'transacting',
				event: 'close',
				to: 'disconnected',
			},
			expectedResult: 'ok',
		},
		{
			transition: {
				name: 'connected surfaces CONSTRAINT and stays connected',
				from: 'connected',
				event: 'constraintError',
				to: 'connected',
			},
			expectedResult: 'CONSTRAINT',
		},
		{
			transition: {
				name: 'connected surfaces BUSY on locked file and stays connected',
				from: 'connected',
				event: 'busyError',
				to: 'connected',
			},
			expectedResult: 'BUSY',
		},
		{
			transition: {
				name: 'connected rejects async transact with INVALID',
				from: 'connected',
				event: 'transactAsync',
				to: 'connected',
			},
			expectedResult: 'INVALID',
		},
	]

	return specs.map(({ transition, expectedResult }) => ({
		transition,
		arrange: (context, state) => {
			arrangeSQLiteDatabase(context.db, state, transition.event !== 'busyError')
		},
		act: (context, event) => {
			const result = applySQLiteMatrixEvent(context.db, event, context.path)
			if (result !== expectedResult) {
				context.destroy()
				throw new Error(`Expected result ${expectedResult} but observed ${result}`)
			}
		},
		assert: (context, expected) => {
			const observed = readSQLiteLifecycleState(context.db)
			if (observed === 'transacting' && transition.event === 'savepointCommit') {
				const row = context.db.prepare('SELECT id FROM items WHERE id = ?').get(['sp-commit'])
				if (row?.['id'] !== 'sp-commit') {
					context.destroy()
					throw new Error('Expected savepointCommit row to be visible inside transaction')
				}
			}
			if (observed === 'transacting' && transition.event === 'savepointRollback') {
				const rolled = context.db.prepare('SELECT id FROM items WHERE id = ?').get(['sp-rollback'])
				const seeded = context.db.prepare('SELECT id FROM items WHERE id = ?').get(['seed'])
				if (rolled !== undefined || seeded?.['id'] !== 'seed') {
					context.destroy()
					throw new Error('Expected savepointRollback to discard inner row and keep outer row')
				}
			}
			context.destroy()
			if (observed !== expected) {
				throw new Error(`Expected state ${expected} but observed ${observed}`)
			}
		},
	}))
}

/** Produces planted negative-control matrices for each matrix scanner family. */
export function buildSQLiteNegativeControls(matrix: Matrix): {
	readonly conflict: Matrix
	readonly missingTransition: Matrix
	readonly unreachable: Matrix
	readonly sink: Matrix
	readonly ungroundedProse: Matrix
	readonly droppedRow: Matrix
} {
	const firstRow = matrix.rows[0]
	const lastRow = matrix.rows[matrix.rows.length - 1]
	if (firstRow === undefined || lastRow === undefined) {
		throw new Error('SQLite matrix must contain rows to build negative controls')
	}

	const conflict = replaceMatrixWhy(
		appendMatrixConflict(matrix, firstRow.id, 'to', 'disconnected'),
		`${matrix.scope}-999`,
		'Planted conflict control.',
	)

	const missingTransition = dropMatrixRow(matrix, 'sqlite-17')

	const unreachable = replaceMatrixOutcome(matrix, 'sqlite-17', 'to', 'connected')

	const sink = matrix.rows
		.filter((row) =>
			row.checks.some((check) => check.field === 'from' && check.value === 'transacting'),
		)
		.reduce((current, row) => replaceMatrixOutcome(current, row.id, 'to', 'transacting'), matrix)

	const ungroundedProse = replaceMatrixWhy(
		replaceMatrixRow(matrix, lastRow.id, (row) => ({
			...row,
			checks: [{ field: 'from', comparison: 'equals', value: 'transacting' }],
		})),
		lastRow.id,
		'Savepoint executes without checking event.',
	)

	const droppedRow = dropMatrixRow(matrix, lastRow.id)

	return {
		conflict,
		missingTransition,
		unreachable,
		sink,
		ungroundedProse,
		droppedRow,
	}
}

/**
 * Builds the recording replacement for `DatabaseSync.prototype.prepare`: it pushes the SQL of
 * each call, then runs the native method it replaces with the caller's arguments.
 *
 * @param original - The native `prepare` method to run after each reading
 * @param readings - The list that receives the SQL of each call
 * @returns A method with the native signature
 */
export function createPreparePatch(
	original: DatabaseSync['prepare'],
	readings: string[],
): DatabaseSync['prepare'] {
	return function (
		this: DatabaseSync,
		...parameters: Parameters<DatabaseSync['prepare']>
	): StatementSync {
		readings.push(parameters[0])
		return original.apply(this, parameters)
	}
}

/**
 * Reads every statement a run compiles on the real engine: it wraps
 * `DatabaseSync.prototype.prepare` for the length of `run`, restores the native method after
 * `run` returns or throws, and returns the SQL of each call.
 *
 * @param run - The synchronous calls under measurement
 * @returns The SQL each native `prepare` call received, in call order
 *
 * @remarks
 * The wrapper runs the native method, so the engine compiles as it does unrecorded. `run` is
 * synchronous, so no other test's statement reaches the recorder.
 */
export function recordStatements(run: () => void): readonly string[] {
	const readings: string[] = []
	const original = DatabaseSync.prototype.prepare
	Object.defineProperty(DatabaseSync.prototype, 'prepare', {
		value: createPreparePatch(original, readings),
		configurable: true,
		writable: true,
	})
	try {
		run()
	} finally {
		Object.defineProperty(DatabaseSync.prototype, 'prepare', {
			value: original,
			configurable: true,
			writable: true,
		})
	}
	return readings
}
