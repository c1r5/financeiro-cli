import { CATEGORIAS } from 'financeiro-sdk';
import { isDebtCategory } from '../sdk';

/**
 * Categorias de saída que a faixa geral aceita e que podem receber teto.
 *
 * `poupanca` e `investimento` saem por destino, não por consumo; dívida, impostos
 * e transferência ficam fora por terem leitura própria.
 */
export const BAND_CATEGORIES = new Set<string>(
	CATEGORIAS.filter(
		(category) =>
			category.fluxo.includes('saida') &&
			!isDebtCategory(category.value) &&
			category.value !== 'poupanca' &&
			category.value !== 'investimento'
	).map((category) => category.value)
);

export function inBandCategory(value: string): boolean {
	return BAND_CATEGORIES.has(value);
}
