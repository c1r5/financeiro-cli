import { expect, test } from 'bun:test';
import { simples } from './simples';

test('Fator R acima de 18% cai no Anexo III com a alíquota efetiva da faixa', () => {
	const result = simples({
		month: '2026-12',
		revenueMonth: 3_000_000,
		rbt12: 30_000_000,
		payroll12: 6_000_000,
		prolabore: 300_000
	});
	expect(result.annex).toBe('iii');
	expect(result.factorR).toBe(2000);
	expect(result.bracket.index).toBe(2);
	expect(result.bracket.nominal).toBe(1120);
	expect(result.effective).toBe(808);
	expect(result.das).toBe(242_400);
	expect(result.inss).toBe(33_000);
	expect(result.netProlabore).toBe(267_000);
	expect(result.available).toBe(2_724_600);
	expect(result.warnings).toEqual([]);
	expect(result.tableYear).toBe(2026);
});

test('Fator R abaixo de 18% cai no Anexo V e aponta o piso de pró-labore', () => {
	const result = simples({
		month: '2026-12',
		revenueMonth: 3_000_000,
		rbt12: 30_000_000,
		payroll12: 3_000_000,
		prolabore: 300_000
	});
	expect(result.annex).toBe('v');
	expect(result.factorR).toBe(1000);
	expect(result.effective).toBe(1650);
	expect(result.das).toBe(495_000);
	expect(result.minimumProlabore).toBe(450_000);
	expect(result.warnings).toContain('prolabore_below_floor');
});

test('início de atividade usa a nominal da primeira faixa e compara com o Anexo V', () => {
	const result = simples({
		month: '2026-12',
		revenueMonth: 3_000_000,
		rbt12: 0,
		payroll12: 0,
		prolabore: 300_000,
		activityStart: '2026-12'
	});
	expect(result.startOfActivity).toBe(true);
	expect(result.annex).toBe('iii');
	expect(result.effective).toBe(600);
	expect(result.das).toBe(180_000);
	expect(result.comparison).toEqual({ annex: 'v', nominal: 1550, das: 465_000 });
	expect(result.warnings).toContain('start_of_activity');
});

test('RBT12 acima do limite do Simples avisa e escolhe o Anexo V', () => {
	const result = simples({
		month: '2026-12',
		revenueMonth: 3_000_000,
		rbt12: 500_000_000,
		payroll12: 1_000_000,
		prolabore: 300_000
	});
	expect(result.warnings).toContain('above_rbt12_limit');
	expect(result.annex).toBe('v');
	expect(result.bracket.index).toBe(6);
});

test('honorários, alvará e outros custos saem do lucro residual', () => {
	const result = simples({
		month: '2026-12',
		revenueMonth: 3_000_000,
		rbt12: 30_000_000,
		payroll12: 6_000_000,
		prolabore: 300_000,
		fees: 50_000,
		license: 120_000,
		otherCosts: 20_000
	});
	expect(result.licenseMonthly).toBe(10_000);
	expect(result.residualProfit).toBe(2_377_600);
	expect(result.available).toBe(2_644_600);
});
