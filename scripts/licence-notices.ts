import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Metafile } from 'esbuild';
import { PRODUCT_NAME } from '../shared/identity.ts';

export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt';

// The licences a bundled library may have, each with words that its text must hold.
// Before adding one, check that the release meets its conditions.
const allowedLicences = new Map([
  ['Apache-2.0', /Apache License\s+Version 2\.0/],
  ['BSD-3-Clause', /Redistribution and use in source and binary forms/],
  ['ISC', /Permission to use, copy, modify, and\/or distribute/],
  ['MIT', /Permission is hereby granted, free of charge/],
]);

interface Library {
  title: string;
  licence: string;
  repository?: string;
  texts: string[];
  hasLicenceText: boolean;
}

async function readLibrary(directory: string): Promise<Library> {
  const info = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  const title = `${info.name} ${info.version}`;
  const words = allowedLicences.get(info.license);
  if (!words) throw new Error(`The bundled library ${title} has the licence ${JSON.stringify(info.license)}, which is not allowed.`);
  const names = (await readdir(directory)).filter((name) => /^(?:licen[cs]e|copying|notice)/i.test(name)).sort();
  const texts = await Promise.all(names.map(async (name) => (
    (await readFile(join(directory, name), 'utf8')).replaceAll('\r\n', '\n').replace(/^\s*\n|\s+$/g, '')
  )));
  return {
    title, licence: info.license, repository: info.repository?.url ?? info.repository,
    texts, hasLicenceText: texts.some((text) => words.test(text)),
  };
}

/** The licence texts of every library whose code the bundler put into an output. `root` is where the bundler ran. */
export async function licenceNotices(root: string, metafiles: Pick<Metafile, 'outputs'>[]) {
  const directories = new Set<string>();
  for (const { outputs } of metafiles) {
    for (const output of Object.values(outputs)) {
      for (const [path, { bytesInOutput }] of Object.entries(output.inputs)) {
        const directory = path.match(/^.*\bnode_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
        if (directory && bytesInOutput > 0) directories.add(directory);
      }
    }
  }
  const libraries = await Promise.all([...directories].sort().map((directory) => readLibrary(join(root, directory))));
  const sections = libraries.map((library) => {
    const { title, licence, repository } = library;
    const texts = [...library.texts];
    if (!library.hasLicenceText) {
      // Some repositories publish several packages and leave the licence file out of one.
      const sibling = libraries.find((other) => (
        other.hasLicenceText && other.licence === licence && repository && other.repository === repository
      ));
      if (!sibling) throw new Error(`The bundled library ${title} has no ${licence} licence text.`);
      texts.push(`(The package has no licence file. This text is from ${sibling.title}, of the same repository.)`, ...sibling.texts);
    }
    return `${'='.repeat(80)}\n${title}\nLicence: ${licence}\n\n${texts.join('\n\n')}\n`;
  });
  return `${PRODUCT_NAME} contains code of the libraries below, under these licences.\n\n${sections.join('\n')}`;
}
