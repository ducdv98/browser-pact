import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { agentInstructions, tools } from '../mcp/tool-schemas.ts';

type Schema = z.core.JSONSchema.JSONSchema;
type CommonTypes = ReadonlyMap<string, string>;

const jsonRef = { $ref: '#/$defs/json' };
const jsonSchema: Schema = {
  anyOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'null' },
    { type: 'array', items: jsonRef },
    { type: 'object', propertyNames: { type: 'string' }, additionalProperties: jsonRef },
  ],
};
// Claude Code cuts server instructions, and the description of a tool that loads upfront,
// after 4,096 characters. This leaves some room.
const maximumTextLength = 4_000;
const diagnostics: string[] = [];

function splitFields(text: string) {
  // Commas inside annotations, nested object fields and Markdown code spans are data.
  const fields: string[] = [];
  let start = 0;
  let depth = 0;
  let inCode = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '`') inCode = !inCode;
    if (inCode) continue;
    if ('({'.includes(character)) depth++;
    if (')}'.includes(character)) depth--;
    if (character === ',' && depth === 0) {
      fields.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  fields.push(text.slice(start).trim());
  return fields;
}

function range(text: string) {
  const match = /^(?:(≤|≥)\s*)?(-?\d+(?:\.\d+)?)(?:\s*[–-]\s*(-?\d+(?:\.\d+)?))?$/.exec(text);
  if (!match) throw new Error(`invalid limit ${JSON.stringify(text)}`);
  const [, operator, first, last] = match;
  return {
    minimum: operator !== '≤' ? Number(first) : undefined,
    maximum: operator === '≤' ? Number(first) : last === undefined ? undefined : Number(last),
  };
}

function arrayOf(items: Schema, text: string): Schema {
  const { minimum, maximum } = range(text);
  return { type: 'array', items, minItems: minimum, maxItems: maximum };
}

function parseType(annotation: string, path: string, commonTypes: CommonTypes): Schema {
  if (annotation.startsWith('regex ')) return { type: 'string', pattern: annotation.slice(6) };
  if (annotation.includes(' or ')) {
    return { anyOf: annotation.split(' or ').map((choice) => parseType(choice, path, commonTypes)) };
  }
  if (annotation.includes('|')) {
    const values = annotation.split('|').map((value) => value.trim());
    if (!values.every((value) => /^[\w-]+$/.test(value))) throw new Error('invalid enum values');
    return { type: 'string', enum: values };
  }
  if (annotation === 'any JSON') return jsonRef;
  if (annotation === 'object of strings') {
    return { type: 'object', propertyNames: { type: 'string' }, additionalProperties: { type: 'string' } };
  }
  if (annotation === 'object') return { type: 'object', additionalProperties: {} };
  if (annotation.startsWith('{') && annotation.endsWith('}')) {
    return parseFields(splitFields(annotation.slice(1, -1)), path, commonTypes);
  }

  const product = /^(.+?) × (.+)$/.exec(annotation);
  if (product) {
    return arrayOf(parseType(product[2].startsWith('{') ? product[2] : `≤ ${product[2]}`, `${path}[]`, commonTypes), product[1]);
  }
  const array = /^(.+?) (?:strings|absolute paths)$/.exec(annotation);
  if (array) return arrayOf({ type: 'string' }, array[1]);
  if (annotation === '1-based') return { type: 'integer', minimum: 1 };
  const explicitType = /^(string|bool|boolean|int|integer|number)(?:\s|$)/.exec(annotation);
  const name = path.split('.').at(-1);
  const type = explicitType?.[1] ?? (name && commonTypes.get(name)) ?? 'string';
  const limits = annotation.slice(explicitType?.[0].length ?? 0).replace(/ chars$/, '').trim();
  if (type === 'bool' || type === 'boolean') {
    if (limits) throw new Error('boolean parameters cannot have limits');
    return { type: 'boolean' };
  }

  const { minimum, maximum } = limits ? range(limits) : {};
  if (type === 'string') return { type, minLength: minimum, maxLength: maximum };
  return { type: type === 'number' ? 'number' : 'integer', minimum, maximum };
}

function parseFields(
  fields: string[], path: string, commonTypes: CommonTypes,
  groups: ReadonlyMap<string, string[]> = new Map(),
): Schema {
  const properties: NonNullable<Schema['properties']> = Object.create(null);
  const required: string[] = [];
  for (const field of fields) {
    const group = groups.get(field);
    if (group) {
      const shared = parseFields(group, path, commonTypes);
      for (const [name, definition] of Object.entries(shared.properties ?? {})) {
        if (Object.hasOwn(properties, name)) diagnostics.push(`${path}.${name}: duplicate parameter`);
        properties[name] = definition;
      }
      required.push(...shared.required ?? []);
      continue;
    }

    const match = /^([\w-]+)(\?)?(?:\s+(.*))?$/.exec(field.replaceAll('`', '').replace(/(?<=\d),(?=\d{3}\b)/g, ''));
    if (!match) {
      diagnostics.push(`${path}: invalid parameter declaration ${JSON.stringify(field)}`);
      continue;
    }
    const [, name, optional, details = ''] = match;
    const parameterPath = `${path}.${name}`;
    if (Object.hasOwn(properties, name)) {
      diagnostics.push(`${parameterPath}: duplicate parameter`);
      continue;
    }
    try {
      const annotation = details.startsWith('(') && details.endsWith(')') ? details.slice(1, -1) : details;
      let [type, defaultValue] = annotation.split(';', 1)[0].split(/,\s*default\s+|^default\s+/);
      if (/^(?:true|false|-?\d+(?:\.\d+)?)$/.test(type)) {
        defaultValue = type;
        type = /^(true|false)$/.test(type) ? 'bool' : 'number';
      }
      const schema = parseType(type.trim(), parameterPath, commonTypes);
      if (defaultValue !== undefined) {
        schema.default = /^[a-z_][\w-]*$/i.test(defaultValue) && !/^(true|false|null)$/.test(defaultValue)
          ? defaultValue
          : JSON.parse(defaultValue);
      }
      properties[name] = schema;
      if (!optional && defaultValue === undefined) required.push(name);
    } catch (error) {
      diagnostics.push(`${parameterPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { type: 'object', properties, required };
}

function parseSpecification(markdown: string) {
  const section = /^## MCP tools\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(markdown)?.[1];
  if (section === undefined) throw new Error('Technical specification is missing the MCP tools section');
  const instructions = /^### Agent instructions\r?\n[\s\S]*?^```text\r?\n([\s\S]*?)\r?\n^```$/m.exec(section)?.[1];
  if (instructions === undefined) diagnostics.push('Agent instructions: missing text block');

  const lengthUnit = /^.*\bString length limits count ([^.\r\n]+)\./m.exec(section)?.[1];
  compare('MCP tools', 'string length unit', 'Unicode code points', lengthUnit);

  const commonTypes = new Map<string, string>();
  const common = /Common parameter types: (.*?) are (strings|integers|numbers|booleans); a \*\*(\w+)\*\* is an? (string|integer|number|boolean)\b/.exec(section);
  if (common) {
    for (const [, name] of common[1].matchAll(/`(\w+)`/g)) commonTypes.set(name, common[2].slice(0, -1));
    commonTypes.set(common[3], common[4]);
  } else {
    diagnostics.push('MCP tools: missing common parameter types');
  }

  const groups = new Map<string, string[]>();
  for (const [, name, declaration] of section.matchAll(/^- \*\*(\w+Opts):\*\* (.+)$/gm)) {
    const fields = declaration.replace(/\.$/, '').split(/; (?=`)/).map((option) => option.split(' — ', 1)[0]);
    groups.set(name, fields);
  }

  const schemas = new Map<string, Schema>();
  const tables = section.split(/^### Agent instructions\r?$/m, 1)[0];
  for (const [, toolCell, cells] of tables.matchAll(/^\|\s*([^|]+?)\s*\|(.*)$/gm)) {
    if (toolCell === 'Tool' || /^:?-+:?$/.test(toolCell)) continue;
    const name = toolCell.replace(/^`(.+)`$/, '$1');
    const parameters = cells.split(/(?<!\\)\|/, 1)[0].trim();
    if (schemas.has(name)) {
      diagnostics.push(`${name}: duplicate tool`);
      continue;
    }
    const fields = parameters === '–' ? [] : splitFields(parameters
      .replace(/\\([|_])/g, '$1')
      .replaceAll('` or `', '`, `'));
    const root = parseFields(fields, name, commonTypes, groups);
    root.$defs = { json: jsonSchema };
    schemas.set(name, root);
  }
  return { instructions, schemas };
}

const attributes: Readonly<Record<string, string>> = {
  type: 'type', default: 'default', enum: 'enum', const: 'allowed value', pattern: 'pattern',
  minimum: 'minimum', maximum: 'maximum',
  exclusiveMinimum: 'exclusive minimum', exclusiveMaximum: 'exclusive maximum',
  minItems: 'minimum items', maxItems: 'maximum items',
  minLength: 'minimum code points', maxLength: 'maximum code points',
  'x-utf16-minLength': 'minimum UTF-16 units', 'x-utf16-maxLength': 'maximum UTF-16 units',
  minProperties: 'minimum properties', maxProperties: 'maximum properties',
};
const specialKeywords = new Set([
  '$schema', '$ref', '$defs', 'properties', 'required', 'items', 'additionalProperties',
  'propertyNames', 'anyOf', 'title', 'description', 'examples', '$comment',
]);

function compare(path: string, setting: string, expected: unknown, actual: unknown) {
  if (!isDeepStrictEqual(expected, actual)) {
    diagnostics.push(`${path}: ${setting}: expected ${JSON.stringify(expected) ?? 'unset'}, got ${JSON.stringify(actual) ?? 'unset'}`);
  }
}

function checkTextLength(label: string, text: string) {
  if (text.length > maximumTextLength) {
    diagnostics.push(`${label}: ${text.length} characters, maximum ${maximumTextLength}`);
  }
}

function compareSchemas(path: string, expectedRoot: Schema, actualRoot: Schema) {
  function visit(location: string, spec: Schema | boolean, source: Schema | boolean, ancestors: [Schema, Schema][] = []) {
    if (typeof spec === 'boolean' || typeof source === 'boolean') {
      compare(location, 'schema', spec, source);
      return;
    }
    const expected = spec.$ref ? expectedRoot.$defs?.[spec.$ref.split('/').at(-1)!] : spec;
    const actual = source.$ref ? actualRoot.$defs?.[source.$ref.split('/').at(-1)!] : source;
    if (!expected || !actual) {
      diagnostics.push(`${location}: unresolved schema reference`);
      return;
    }
    if (ancestors.some(([left, right]) => left === expected && right === actual)) return;
    const next = [...ancestors, [expected, actual] as [Schema, Schema]];

    const keywords = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of keywords) {
      if (specialKeywords.has(key)) continue;
      const value = (schema: Schema) => {
        if (key === 'enum') return schema.enum?.toSorted();
        if (schema.type === 'integer' && key === 'minimum' && schema.minimum === Number.MIN_SAFE_INTEGER) return undefined;
        if (schema.type === 'integer' && key === 'maximum' && schema.maximum === Number.MAX_SAFE_INTEGER) return undefined;
        return schema[key];
      };
      compare(location, attributes[key] ?? key, value(expected), value(actual));
    }

    const expectedProps = expected.properties ?? {};
    const actualProps = actual.properties ?? {};
    for (const name of Object.keys(expectedProps)) {
      const field = `${location}.${name}`;
      if (!Object.hasOwn(actualProps, name)) {
        diagnostics.push(`${field}: missing parameter in source`);
      } else {
        compare(field, 'required', expected.required?.includes(name) ?? false, actual.required?.includes(name) ?? false);
        visit(field, expectedProps[name], actualProps[name], next);
      }
    }
    for (const name of Object.keys(actualProps)) {
      if (!Object.hasOwn(expectedProps, name)) diagnostics.push(`${location}.${name}: extra parameter in source`);
    }

    for (const [key, suffix] of [['items', '[]'], ['additionalProperties', '.*'], ['propertyNames', '.<key>']] as const) {
      const expectedChild = expected[key];
      const actualChild = actual[key];
      if (typeof expectedChild === 'object' && typeof actualChild === 'object'
        && !Array.isArray(expectedChild) && !Array.isArray(actualChild)) {
        visit(`${location}${suffix}`, expectedChild, actualChild, next);
      } else {
        compare(`${location}${suffix}`, key, expectedChild, actualChild);
      }
    }

    const expectedChoices = expected.anyOf ?? [];
    const actualChoices = actual.anyOf ?? [];
    compare(location, 'number of alternatives', expectedChoices.length, actualChoices.length);
    for (const [index, choice] of expectedChoices.entries()) {
      if (actualChoices[index]) visit(`${location} (alternative ${index + 1})`, choice, actualChoices[index], next);
    }
  }

  visit(path, expectedRoot, actualRoot);
}

function check(path: string | URL) {
  const { instructions, schemas } = parseSpecification(readFileSync(path, 'utf8'));
  const actualTools = new Set<string>();
  for (const { name, inputSchema, description } of tools) {
    checkTextLength(`${name}: description`, description);
    if (actualTools.has(name)) diagnostics.push(`${name}: duplicate tool in source`);
    actualTools.add(name);
    const expected = schemas.get(name);
    if (expected === undefined) {
      diagnostics.push(`${name}: extra tool in source`);
      continue;
    }
    try {
      compareSchemas(name, expected, z.toJSONSchema(inputSchema, { io: 'input' }));
    } catch (error) {
      diagnostics.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const name of schemas.keys()) {
    if (!actualTools.has(name)) diagnostics.push(`${name}: missing tool in source`);
  }

  // The specification must equal the shipped text, so its length stands for both.
  if (instructions !== undefined) checkTextLength('Agent instructions', instructions);
  if (instructions !== undefined && instructions !== agentInstructions) {
    let index = 0;
    while (instructions[index] === agentInstructions[index]) index++;
    const precedingLines = instructions.slice(0, index).split('\n');
    const column = precedingLines.at(-1)!.length + 1;
    compare(`Agent instructions (line ${precedingLines.length}, column ${column})`, 'first differing character',
      instructions[index], agentInstructions[index]);
  }
}

try {
  check(process.argv[2] ?? new URL('../docs/Technical specification.md', import.meta.url));
} catch (error) {
  diagnostics.push(error instanceof Error ? error.message : String(error));
}
if (diagnostics.length) {
  console.error(diagnostics.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Tool schema check passed for ${tools.length} tools and the agent instructions.`);
}
