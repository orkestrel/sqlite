import { createSQLiteDatabase, SQLiteError, SQLITE_BUSY, SQLITE_CONSTRAINT } from '@src/server'
import { isObject } from '@orkestrel/contract'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import {
	applySQLiteMatrixEvent,
	arrangeSQLiteDatabase,
	buildSQLiteNegativeControls,
	buildSQLiteScenarios,
	captureNativeBusyError,
	captureNativeConstraintError,
	collectSQLiteCases,
	createPreparePatch,
	createSQLiteScenarioContext,
	createTestDatabase,
	lockDatabase,
	observeSQLiteCase,
	readSQLiteLifecycleState,
	readSQLiteMatrix,
	recordStatements,
	resolveSQLiteMatrixDirectory,
	seedUsers,
	SQLITE_CASE_SPECS,
	SQLITE_MATRIX_EVENTS,
	SQLITE_MATRIX_INITIAL,
	SQLITE_MATRIX_SPOKEN,
	SQLITE_MATRIX_STATES,
	sqliteErrorCode,
} from './setupServer.js'

// tests/setupServer.test.ts — proves the Node-only helpers the server suites share:
// `sqliteErrorCode` asserting an error code unconditionally, `seedUsers` filling a
// `users` table, and the scenario builders `captureNativeConstraintError`,
// `lockDatabase`, and `captureNativeBusyError` that produce genuine native faults.
// This module has no browser or service half: `tests/setupServer.ts` is Node-only
// server test infrastructure, so every contract below is proven here in full.

describe('setupServer', () => {
	const scratch = createScratch({ prefix: 'sqlite-setup-server-test-' })
	afterAll(() => scratch.destroy())

	describe('createTestDatabase', () => {
		it('opens a connected in-memory database with an empty users table', () => {
			const db = createTestDatabase()
			expect(db.connected).toBe(true)
			expect(db.prepare('SELECT id, name, age FROM users').all()).toEqual([])
			seedUsers(db)
			expect(db.prepare('SELECT id FROM users ORDER BY id').all()).toEqual([
				{ id: 'u1' },
				{ id: 'u2' },
				{ id: 'u3' },
			])
			db.close()
		})
	})

	describe('sqliteErrorCode', () => {
		it('returns the thrown SQLiteError code', () => {
			const code = 'CONSTRAINT'
			expect(
				sqliteErrorCode(() => {
					throw new SQLiteError(code, 'unique constraint failed')
				}),
			).toBe(code)
		})

		it('returns NOT_SQLITE_ERROR for a thrown value that is not a SQLiteError', () => {
			expect(
				sqliteErrorCode(() => {
					throw new TypeError('not a sqlite fault')
				}),
			).toBe('NOT_SQLITE_ERROR')
		})

		it('returns NO_THROW when action does not throw', () => {
			expect(sqliteErrorCode(() => 'unrelated result')).toBe('NO_THROW')
		})
	})

	describe('seedUsers', () => {
		it('inserts the deterministic users in id order', () => {
			const db = createSQLiteDatabase()
			db.connect()
			db.execute('CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, age INTEGER)')
			seedUsers(db)
			expect(db.prepare('SELECT * FROM users ORDER BY id').all()).toEqual([
				{ id: 'u1', name: 'Ada', age: 36 },
				{ id: 'u2', name: 'Lin', age: 29 },
				{ id: 'u3', name: 'Max', age: 41 },
			])
			db.close()
		})
	})

	describe('captureNativeConstraintError', () => {
		it('returns the raw native error carrying the SQLITE_CONSTRAINT result code', () => {
			const error = captureNativeConstraintError()
			expect(error).toBeInstanceOf(Error)
			expect(
				isObject(error) && 'errcode' in error && typeof error.errcode === 'number'
					? error.errcode & 0xff
					: undefined,
			).toBe(SQLITE_CONSTRAINT)
		})
	})

	describe('lockDatabase', () => {
		it('holds an open transaction that locks the file against another connection', () => {
			const path = join(scratch.path, 'lock.db')
			const holder = lockDatabase(path)
			expect(holder.isTransaction).toBe(true)

			const contender = createSQLiteDatabase({ path, timeout: 50 })
			contender.connect()
			expect(sqliteErrorCode(() => contender.execute('INSERT INTO t VALUES (2)'))).toBe('BUSY')
			contender.close()

			holder.exec('ROLLBACK')
			holder.close()
		})
	})

	describe('captureNativeBusyError', () => {
		it('returns the raw native error carrying the SQLITE_BUSY result code', () => {
			const error = captureNativeBusyError(join(scratch.path, 'busy.db'))
			expect(error).toBeInstanceOf(Error)
			expect(
				isObject(error) && 'errcode' in error && typeof error.errcode === 'number'
					? error.errcode & 0xff
					: undefined,
			).toBe(SQLITE_BUSY)
		})

		it('releases both connections, so a later write to the same file succeeds', () => {
			const path = join(scratch.path, 'released.db')
			captureNativeBusyError(path)

			const writer = createSQLiteDatabase({ path, timeout: 50 })
			writer.connect()
			expect(sqliteErrorCode(() => writer.execute('INSERT INTO t VALUES (3)'))).toBe('NO_THROW')
			expect(writer.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 1 })
			writer.close()
		})
	})

	describe('sqlite matrix setup helpers', () => {
		it('resolves the matrices directory and reads the sqlite matrix', () => {
			const directory = resolveSQLiteMatrixDirectory()
			const matrix = readSQLiteMatrix()

			expect(directory.replaceAll('\\', '/')).toContain('tests/fixtures/matrices')
			expect(matrix.scope).toBe('sqlite')
			expect(matrix.rows).toHaveLength(42)
			expect(matrix.findings).toEqual([])
		})

		it('exports complete state, event, initial, and spoken catalogs', () => {
			expect(SQLITE_MATRIX_STATES).toEqual(['disconnected', 'connected', 'transacting'])
			expect(SQLITE_MATRIX_EVENTS).toHaveLength(14)
			expect(SQLITE_MATRIX_INITIAL).toEqual(['disconnected'])
			expect(SQLITE_MATRIX_SPOKEN.length).toBeGreaterThan(0)
		})

		it('arranges, transitions, and observes real SQLite lifecycle states', () => {
			const db = createSQLiteDatabase()
			expect(readSQLiteLifecycleState(db)).toBe('disconnected')

			arrangeSQLiteDatabase(db, 'transacting', true)
			expect(readSQLiteLifecycleState(db)).toBe('transacting')
			expect(applySQLiteMatrixEvent(db, 'commit', ':memory:')).toBe('ok')
			expect(readSQLiteLifecycleState(db)).toBe('connected')
			db.close()
		})

		it('observes a single case and collects the full SQLite case corpus', () => {
			const first = SQLITE_CASE_SPECS[0]
			if (first === undefined) throw new Error('Expected at least one SQLite case spec')
			const single = observeSQLiteCase(first, scratch.path)
			expect(single.observed).toEqual({
				to: 'connected',
				connected: 'yes',
				transacting: 'no',
				result: 'ok',
			})

			const cases = collectSQLiteCases()
			expect(cases).toHaveLength(SQLITE_CASE_SPECS.length)
		})

		it('builds sequential scenarios and contexts that clean up scratch resources', async () => {
			const scenarios = buildSQLiteScenarios()
			expect(scenarios.length).toBeGreaterThan(0)
			const savepointScenario = scenarios.find(
				(entry) => entry.transition.event === 'savepointCommit',
			)
			if (savepointScenario === undefined) throw new Error('Expected a savepointCommit scenario')

			const context = createSQLiteScenarioContext(savepointScenario)
			await savepointScenario.arrange(context, savepointScenario.transition.from)
			await savepointScenario.act(context, savepointScenario.transition.event)
			await savepointScenario.assert(context, savepointScenario.transition.to)
		})

		it('builds planted negative-control matrices from the parsed sqlite matrix', () => {
			const matrix = readSQLiteMatrix()
			const controls = buildSQLiteNegativeControls(matrix)

			expect(controls.conflict.rows.length).toBe(matrix.rows.length + 1)
			expect(controls.missingTransition.rows.length).toBe(matrix.rows.length - 1)
			expect(controls.unreachable.rows.length).toBe(matrix.rows.length)
			expect(controls.sink.rows.length).toBe(matrix.rows.length)
			expect(controls.ungroundedProse.rows.length).toBe(matrix.rows.length)
			expect(controls.droppedRow.rows.length).toBe(matrix.rows.length - 1)
		})
	})

	describe('createPreparePatch', () => {
		it('records the SQL of each call and returns the statement the native method compiles', () => {
			const database = new DatabaseSync(':memory:')
			try {
				const readings: string[] = []
				const patch = createPreparePatch(DatabaseSync.prototype.prepare, readings)
				const statement = patch.call(database, 'SELECT 7 AS n')
				expect(readings).toEqual(['SELECT 7 AS n'])
				expect(statement.get()).toEqual({ n: 7 })
			} finally {
				database.close()
			}
		})
	})

	describe('recordStatements', () => {
		it('reads the SQL of each statement a run compiles, and none from a run that compiles none', () => {
			const database = new DatabaseSync(':memory:')
			try {
				const compiled = recordStatements(() => {
					database.prepare('SELECT 1 AS n')
					database.prepare('SELECT 2 AS n')
				})
				expect(compiled).toEqual(['SELECT 1 AS n', 'SELECT 2 AS n'])
				expect(recordStatements(() => undefined)).toEqual([])
			} finally {
				database.close()
			}
		})

		it('restores the native method after a run that returns', () => {
			const native = DatabaseSync.prototype.prepare
			recordStatements(() => undefined)
			expect(DatabaseSync.prototype.prepare).toBe(native)
		})

		it('restores the native method after a run that throws', () => {
			const native = DatabaseSync.prototype.prepare
			expect(() =>
				recordStatements(() => {
					throw new Error('boom')
				}),
			).toThrow('boom')
			expect(DatabaseSync.prototype.prepare).toBe(native)
		})
	})
})
