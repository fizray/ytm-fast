import { basename, resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { globSync } from 'glob';
import { Project } from 'ts-morph';

const kebabToCamel = (text: string) =>
  text.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

const __dirname = dirname(fileURLToPath(import.meta.url));
const globalProject = new Project({
  tsConfigFilePath: resolve(__dirname, '..', 'tsconfig.json'),
  skipAddingFilesFromTsConfig: true,
  skipLoadingLibFiles: true,
  skipFileDependencyResolution: true,
});

export const pluginVirtualModuleGenerator = (
  mode: 'main' | 'preload' | 'renderer',
) => {
  const srcPath = resolve(__dirname, '..', 'src');
  const plugins = globSync([
    'src/plugins/*/index.{js,ts,jsx,tsx}',
    'src/plugins/*.{js,ts,jsx,tsx}',
    '!src/plugins/utils/**/*',
    '!src/plugins/utils/*',
  ]).map((path) => {
    let name = basename(path);
    if (
      name === 'index.ts' ||
      name === 'index.js' ||
      name === 'index.jsx' ||
      name === 'index.tsx'
    ) {
      name = basename(resolve(path, '..'));
    }

    name = name.replace(extname(name), '');

    return { name, path };
  });

  const src = globalProject.createSourceFile(
    'vm:pluginIndexes',
    (writer) => {
      // Static imports avoid NTFS chunk fan-out during Windows startup
      for (const { name, path } of plugins) {
        const absolutePath = resolve(srcPath, '..', path).replace(/\\/g, '/');
        writer.writeLine(
          `import ${kebabToCamel(name)}PluginImport, { pluginStub as ${kebabToCamel(name)}PluginStubImport } from "${absolutePath}";`,
        );
      }

      writer.blankLine();
      const checkMode = mode === 'main' ? 'backend' : mode;
      writer.writeLine(`const ${mode}PluginsMap = {`);
      for (const { name } of plugins) {
        writer.writeLine(
          `  ...(${kebabToCamel(name)}PluginImport['${checkMode}'] ? { "${name}": ${kebabToCamel(name)}PluginImport } : {}),`,
        );
      }
      writer.writeLine('};');
      writer.writeLine(
        `export const ${mode}Plugins = () => Promise.resolve(${mode}PluginsMap);`,
      );
      writer.blankLine();

      writer.writeLine('const allPluginsMap = {');
      for (const { name } of plugins) {
        writer.writeLine(`  "${name}": ${kebabToCamel(name)}PluginStubImport,`);
      }
      writer.writeLine('};');
      writer.writeLine(
        'export const allPlugins = () => Promise.resolve(allPluginsMap);',
      );
      writer.blankLine();
    },
    { overwrite: true },
  );

  return src.getText();
};
