import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BUNDLED_SKILLS, type BundledSkill } from '../skills/bundle.generated';
import pkg from '../../package.json';
import { takeBoolean, type Reply } from './output';

/**
 * `skill` não abre o SQLite: as skills viajam dentro do binário e a instalação
 * escreve apenas arquivos no diretório de skills do agente.
 */
export function runSkill(args: string[], reply: Reply): void {
	const action = args[1];
	const flags = args.slice(2);
	const target = option(flags, '--to') ?? defaultTarget();
	{
		if (action === 'list') {
			const rows = BUNDLED_SKILLS.map((skill) => ({
				slug: skill.slug,
				name: skill.name,
				description: skill.description,
				bytes: byteLength(skill.text),
				installed: existsSync(join(target, skill.slug, 'SKILL.md')),
				path: join(target, skill.slug, 'SKILL.md')
			}));
			reply(
				rows.map(
					(row) =>
						`${row.slug} ${row.bytes} ${row.installed ? 'installed' : 'missing'}`
				),
				{ target, version: pkg.version, skills: rows }
			);
			return;
		}
		if (action === 'show') {
			const slug = flags[0];
			if (!slug) throw new Error('missing skill name');
			const skill = find(slug);
			reply(skill.text.split('\n'), {
				slug: skill.slug,
				name: skill.name,
				description: skill.description,
				text: skill.text
			});
			return;
		}
		if (action === 'install') {
			const force = takeBoolean(flags, '--force');
			const dryRun = takeBoolean(flags, '--dry-run');
			const names = flags.filter((flag) => !flag.startsWith('--'));
			const chosen = names.length === 0 ? BUNDLED_SKILLS : names.map((name) => find(name));
			const installed: string[] = [];
			const skipped: string[] = [];
			for (const skill of chosen) {
				const path = join(target, skill.slug, 'SKILL.md');
				if (existsSync(path) && !force) {
					skipped.push(skill.slug);
					continue;
				}
				if (!dryRun) {
					mkdirSync(join(target, skill.slug), { recursive: true });
					writeFileSync(path, skill.text);
				}
				installed.push(skill.slug);
			}
			if (!dryRun && skipped.length > 0 && installed.length === 0) {
				throw new Error(`skill already installed: ${skipped.join(',')}`);
			}
			const lines = [
				`target ${target}`,
				...(dryRun ? ['dry-run true'] : []),
				...installed.map((slug) => `${dryRun ? 'would-install' : 'installed'} ${slug}`),
				...skipped.map((slug) => `skipped ${slug}`)
			];
			reply(lines, { target, dryRun, installed, skipped });
			return;
		}
		if (action === 'path') {
			reply([target], { target });
			return;
		}
		throw new Error(`unknown skill command: ${action}`);
	}
}

export function defaultTarget(): string {
	const configured = process.env.CLAUDE_SKILLS_DIR;
	if (configured !== undefined && configured !== '') return configured;
	return join(homedir(), '.claude', 'skills');
}

function find(slug: string): BundledSkill {
	const skill = BUNDLED_SKILLS.find((item) => item.slug === slug);
	if (!skill) throw new Error(`unknown skill: ${slug}`);
	return skill;
}

function byteLength(text: string): number {
	return Buffer.byteLength(text, 'utf8');
}

function option(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${name}`);
	args.splice(index, 2);
	return value;
}
