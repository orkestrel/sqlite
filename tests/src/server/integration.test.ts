import {
	executeScenarios,
	filterMatrixDistinct,
	renderMatrixFindings,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import {
	buildSQLiteNegativeControls,
	buildSQLiteScenarios,
	collectSQLiteCases,
	createSQLiteScenarioContext,
	readSQLiteMatrix,
	SQLITE_MATRIX_EVENTS,
	SQLITE_MATRIX_INITIAL,
	SQLITE_MATRIX_SPOKEN,
	SQLITE_MATRIX_STATES,
} from '../../setupServer.js'

describe('SQLite decision and transition matrix', () => {
	const matrix = readSQLiteMatrix()

	it('passes structural and static pairwise conflict checks', () => {
		const findings = scanMatrix(matrix)
		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
	})

	it('proves state-event completeness, determinism, reachability, and sink freedom', () => {
		const findings = scanMatrixTransitions(matrix, {
			states: SQLITE_MATRIX_STATES,
			events: SQLITE_MATRIX_EVENTS,
			initial: SQLITE_MATRIX_INITIAL,
		})
		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
	})

	it('covers every declared state and event catalog value', () => {
		expect(scanMatrixUnlisted(matrix, 'from', SQLITE_MATRIX_STATES)).toEqual([])
		expect(scanMatrixUnlisted(matrix, 'event', SQLITE_MATRIX_EVENTS)).toEqual([])
	})

	it('matches real node:sqlite memory and file executions with zero silent or idle rows', () => {
		const rawCases = collectSQLiteCases()
		const distinct = filterMatrixDistinct(rawCases)
		const subjects = distinct.map(({ subject }) => subject)

		expect(renderMatrixFindings(scanMatrixCases(matrix, distinct, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(matrix, distinct, 'ruled'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'to', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'connected', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'transacting', 'today'))).toBe(
			'',
		)
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'result', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixIdle(matrix, subjects, 'today'))).toBe('')
	})

	it('grounds every prose concept in its checked condition columns', () => {
		const findings = scanMatrixSpoken(matrix, SQLITE_MATRIX_SPOKEN)
		expect(renderMatrixFindings(findings)).toBe('')
		expect(findings).toEqual([])
	})

	it('executes sequential SQLite lifecycle and savepoint scenarios end to end', async () => {
		await expect(
			executeScenarios(buildSQLiteScenarios(), createSQLiteScenarioContext),
		).resolves.toBeUndefined()
	})
})

describe('SQLite matrix planted negative controls', () => {
	const matrix = readSQLiteMatrix()
	const controls = buildSQLiteNegativeControls(matrix)

	it('catches a planted pairwise conflict through scanMatrix', () => {
		const findings = scanMatrix(controls.conflict)
		expect(findings.some((finding) => finding.rule === 'conflict')).toBe(true)
	})

	it('catches a missing transition cell through scanMatrixTransitions', () => {
		const findings = scanMatrixTransitions(controls.missingTransition, {
			states: SQLITE_MATRIX_STATES,
			events: SQLITE_MATRIX_EVENTS,
			initial: SQLITE_MATRIX_INITIAL,
		})
		expect(findings.some((finding) => finding.rule === 'transition')).toBe(true)
	})

	it('catches an unreachable state through scanMatrixTransitions', () => {
		const findings = scanMatrixTransitions(controls.unreachable, {
			states: SQLITE_MATRIX_STATES,
			events: SQLITE_MATRIX_EVENTS,
			initial: SQLITE_MATRIX_INITIAL,
		})
		expect(findings.some((finding) => finding.detail.includes('unreachable from initial'))).toBe(
			true,
		)
	})

	it('catches an unintended sink state through scanMatrixTransitions', () => {
		const findings = scanMatrixTransitions(controls.sink, {
			states: SQLITE_MATRIX_STATES,
			events: SQLITE_MATRIX_EVENTS,
			initial: SQLITE_MATRIX_INITIAL,
		})
		expect(findings.some((finding) => finding.detail.includes('no outgoing exit'))).toBe(true)
	})

	it('catches an unlisted catalog value through scanMatrixUnlisted', () => {
		const findings = scanMatrixUnlisted(matrix, 'event', [...SQLITE_MATRIX_EVENTS, 'vacuum'])
		expect(findings).toHaveLength(1)
		expect(findings[0]?.rule).toBe('column')
	})

	it('catches a dropped row and mismatched observation through scanMatrixCases and scanMatrixSilent', () => {
		const distinct = filterMatrixDistinct(collectSQLiteCases())
		const subjects = distinct.map(({ subject }) => subject)

		const droppedCases = scanMatrixCases(controls.droppedRow, distinct, 'today')
		expect(droppedCases.some((finding) => finding.rule === 'outcome')).toBe(true)

		const silentFindings = scanMatrixSilent(controls.droppedRow, subjects, 'to', 'today')
		expect(silentFindings.some((finding) => finding.rule === 'outcome')).toBe(true)

		const mismatched = distinct.map((entry, index) =>
			index === 0 ? { ...entry, observed: { ...entry.observed, to: 'disconnected' } } : entry,
		)
		expect(
			scanMatrixCases(matrix, mismatched, 'today').some((finding) => finding.rule === 'outcome'),
		).toBe(true)
	})

	it('catches an unreached row through scanMatrixIdle', () => {
		const distinct = filterMatrixDistinct(collectSQLiteCases())
		const partialSubjects = distinct
			.map(({ subject }) => subject)
			.filter((subject) => subject.event !== 'executeWrite')

		const findings = scanMatrixIdle(matrix, partialSubjects, 'today')
		expect(findings.some((finding) => finding.id === 'sqlite-42')).toBe(true)
	})

	it('catches ungrounded prose through scanMatrixSpoken', () => {
		const findings = scanMatrixSpoken(controls.ungroundedProse, SQLITE_MATRIX_SPOKEN)
		expect(findings.some((finding) => finding.rule === 'condition')).toBe(true)
	})
})
