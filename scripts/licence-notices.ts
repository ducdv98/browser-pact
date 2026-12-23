import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Metafile } from 'esbuild';
import { PRODUCT_NAME } from '../shared/identity.ts';

export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt';

// The licences a bundled library may have, each with words from the start and the end of its text.
// Before adding one, check that the release meets its conditions.
const allowedLicences = new Map([
  ['Apache-2.0', /Apache License\s+Version 2\.0[\s\S]*END OF TERMS AND CONDITIONS/],
  ['BSD-3-Clause', /Redistribution and use in source and binary forms[\s\S]*names? of[\s\S]*endorse or promote[\s\S]*POSSIBILITY OF SUCH DAMAGE/],
  ['ISC', /Permission to use, copy, modify, and\/or distribute[\s\S]*PERFORMANCE OF THIS SOFTWARE/],
  ['MIT', /Permission is hereby granted, free of charge[\s\S]*DEALINGS IN\s+THE\s+SOFTWARE/],
]);

interface Library {
  title: string;
  licence: string;
  repository?: string;
  texts: string[];
  hasLicenceFile: boolean;
  /** Lines in its bundled source files that name a copyright holder or the licence of adapted code. */
  credits: string[];
}

const readText = async (path: string) => (await readFile(path, 'utf8')).replaceAll('\r\n', '\n').replace(/^\s*\n|\s+$/g, '');

function creditLines(source: string) {
  return [...source.matchAll(/^\s*(?:\/\*+|\/\/|\*)?!?\s*(.*(?:Copyright (?:\(c\) )?\d{4}|\((?:MIT|ISC|BSD|Apache)\b[^)]*\)).*?)\s*(?:\*\/)?$/gim)]
    .map(([, line]) => line);
}

async function readLibrary(root: string, directory: string, sources: Iterable<string>): Promise<Library> {
  const info = JSON.parse(await readFile(join(root, directory, 'package.json'), 'utf8'));
  const title = `${info.name} ${info.version}`;
  const words = allowedLicences.get(info.license);
  if (!words) throw new Error(`The bundled library ${title} has the licence ${JSON.stringify(info.license)}, which is not allowed.`);
  const names = (await readdir(join(root, directory))).sort();
  const read = (pattern: RegExp) => Promise.all(names.filter((name) => pattern.test(name)).map((name) => readText(join(root, directory, name))));
  const licences = await read(/^(?:licen[cs]e|copying)/i);
  if (licences.length > 0 && !licences.some((text) => words.test(text))) {
    throw new Error(`The licence file of the bundled library ${title} has no complete ${info.license} licence text.`);
  }
  const credits = await Promise.all([...sources].map(async (path) => creditLines(await readFile(join(root, path), 'utf8'))));
  return {
    title, licence: info.license, repository: info.repository?.url ?? info.repository,
    texts: [...licences, ...await read(/^notice/i)], hasLicenceFile: licences.length > 0, credits: credits.flat(),
  };
}

/** The licence texts of every library whose code the bundler put into an output. `root` is where the bundler ran. */
export async function licenceNotices(root: string, metafiles: Pick<Metafile, 'outputs'>[]) {
  const sources = new Map<string, Set<string>>();
  for (const output of metafiles.flatMap(({ outputs }) => Object.values(outputs))) {
    for (const [path, { bytesInOutput }] of Object.entries(output.inputs)) {
      if (bytesInOutput === 0) continue;
      const directory = path.match(/^.*\bnode_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
      if (directory) sources.set(directory, (sources.get(directory) ?? new Set()).add(path));
      else if (path.startsWith('../')) throw new Error(`The bundled file ${path} is outside the project, so its licence is unknown.`);
    }
  }
  const libraries = await Promise.all([...sources.keys()].sort().map((directory) => (
    readLibrary(root, directory, [...sources.get(directory)!].sort())
  )));
  const sections = libraries.map((library) => {
    const { title, licence, repository } = library;
    const texts = [...library.texts];
    if (!library.hasLicenceFile) {
      // Some repositories publish several packages and leave the licence file out of one.
      const sibling = libraries.find((other) => (
        other.hasLicenceFile && other.licence === licence && repository && other.repository === repository
      ));
      if (!sibling) throw new Error(`The bundled library ${title} has no licence text.`);
      texts.unshift(`(The package has no licence file. This text is from ${sibling.title}, of the same repository.)`, ...sibling.texts);
    }
    const credits = [...new Set(library.credits)].filter((line) => !texts.some((text) => text.includes(line))).sort();
    if (credits.length > 0) texts.push(`Named in its source files:\n${credits.join('\n')}`);
    return `${'='.repeat(80)}\n${title}\nLicence: ${licence}\n\n${texts.join('\n\n')}\n`;
  });
  return `${PRODUCT_NAME} contains code of the libraries below, under these licences.\n\n${sections.join('\n')}`;
}
