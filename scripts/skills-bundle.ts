import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Gera `src/skills/bundle.generated.ts` a partir de `skills/<slug>/SKILL.md`.
 *
 * O binário compilado não tem acesso ao diretório `skills/`, então o conteúdo
 * precisa entrar em tempo de build. O arquivo gerado é commitado e o CI
 * confere que ele continua igual ao que o script produz.
 */

interface BundledSkill {
	slug: string;
	name: string;
	description: string;
	text: string;
}

const root = join(import.meta.dir, '..');
const skillsDir = join(root, 'skills');
const output = join(root, 'src', 'skills', 'bundle.generated.ts');

export function loadSkills(dir: string): BundledSkill[] {
	const skills: BundledSkill[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const file = join(dir, entry.name, 'SKILL.md');
		let text: string;
		try {
			text = readFileSync(file, 'utf8');
		} catch {
			continue;
		}
		const meta = frontmatter(text);
		skills.push({
			slug: entry.name,
			name: meta.name ?? entry.name,
			description: meta.description ?? '',
			text
		});
	}
	skills.sort((left, right) => left.slug.localeCompare(right.slug));
	return skills;
}

export function frontmatter(text: string): { name?: string; description?: string } {
	if (!text.startsWith('---\n')) return {};
	const end = text.indexOf('\n---', 4);
	if (end === -1) return {};
	const block = text.slice(4, end).split('\n');
	const result: { name?: string; description?: string } = {};
	let field: 'name' | 'description' | null = null;
	let buffer: string[] = [];
	const flush = (): void => {
		if (!field) return;
		const value = buffer.join(' ').replace(/\s+/g, ' ').trim();
		if (value !== '') result[field] = unquote(value);
		field = null;
		buffer = [];
	};
	for (const line of block) {
		const pair = /^(name|description):\s*(.*)$/.exec(line);
		if (pair) {
			flush();
			field = pair[1] as 'name' | 'description';
			const rest = pair[2] ?? '';
			if (rest === '>' || rest === '|' || rest === '') continue;
			buffer.push(rest);
			continue;
		}
		if (field && /^\s+\S/.test(line)) buffer.push(line.trim());
		else flush();
	}
	flush();
	return result;
}

function unquote(value: string): string {
	const trimmed = value.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		const inner = trimmed.slice(1, -1);
		return trimmed.startsWith('"') ? inner.replace(/\\"/g, '"') : inner;
	}
	return trimmed;
}

export function render(skills: BundledSkill[]): string {
	const rows = skills
		.map(
			(skill) =>
				`\t{\n\t\tslug: ${JSON.stringify(skill.slug)},\n\t\tname: ${JSON.stringify(skill.name)},\n\t\tdescription: ${JSON.stringify(skill.description)},\n\t\ttext: ${JSON.stringify(skill.text)}\n\t}`
		)
		.join(',\n');
	return `// Gerado por scripts/skills-bundle.ts. Não edite à mão.\nexport interface BundledSkill {\n\tslug: string;\n\tname: string;\n\tdescription: string;\n\ttext: string;\n}\n\nexport const BUNDLED_SKILLS: BundledSkill[] = [\n${rows}\n];\n`;
}

if (import.meta.main) {
	const skills = loadSkills(skillsDir);
	const rendered = render(skills);
	if (process.argv.includes('--check')) {
		let current = '';
		try {
			current = readFileSync(output, 'utf8');
		} catch {
			current = '';
		}
		if (current !== rendered) {
			console.error('skills: bundle desatualizado, rode bun scripts/skills-bundle.ts');
			process.exit(1);
		}
		console.log(`skills: ${skills.length} ok`);
	} else {
		writeFileSync(output, rendered);
		console.log(`skills: ${skills.length} -> ${output}`);
	}
}
