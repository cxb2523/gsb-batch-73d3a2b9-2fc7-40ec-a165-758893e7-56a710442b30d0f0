import { dirname, resolve, extname, posix, sep } from 'path';
import { emitWarning, cwd } from 'process';
import { readFileSync } from 'fs';
import { platform } from 'os';

/**
 * @typedef {Object} ShaderTrackingContext
 * @description Isolated dependency-tracking state for a single
 * `loadShader` call. Every transform gets its own context so that
 * recursion and duplicated-import detection only ever see the
 * dependency graph of the entry shader being transformed.
 *
 * @property {Set<string>} allChunks
 *   Lowercased (on Windows) POSIX paths of every chunk already
 *   visited while collecting this entry's dependency graph.
 *
 * @property {Map<string, string[]>} dependentChunks
 *   Map of shaders that import other chunks:
 *   - Key: shader POSIX path that uses other chunks as dependencies
 *   - Value: resolved chunk POSIX paths included within the shader
 *
 * @property {Map<string, string[]>} duplicatedChunks
 *   Map of duplicated shader imports, keyed by the caller path,
 *   used by warning messages.
 *
 * @property {string} recursiveChunk
 *   Path of the chunk that closed a recursion loop; empty when
 *   no recursion was detected.
 */

/**
 * @function
 * @name createTrackingContext
 * @description Creates a fresh, per-transform tracking context.
 * The context is owned by a single `loadShader` invocation and is
 * never shared with (or cleared by) any other concurrent transform.
 *
 * @returns {ShaderTrackingContext} New isolated tracking context
 */
function createTrackingContext () {
  return {
    allChunks: new Set(),
    dependentChunks: new Map(),
    duplicatedChunks: new Map(),
    recursiveChunk: ''
  };
}

/**
 * @function
 * @name getRecursionCaller
 * @description Gets last chunk that caused a
 * recursion error from the context's "dependentChunks" list
 *
 * @param {ShaderTrackingContext} context This transform's tracking context
 *
 * @returns {string} Chunk path that started a recursion
 */
function getRecursionCaller (context) {
  const dependencies = [...context.dependentChunks.keys()];
  return dependencies[dependencies.length - 1];
}

/**
 * @function
 * @name checkDuplicatedImports
 * @description Checks if shader chunk was already included
 * and adds it to the context's "duplicatedChunks" list if yes
 *
 * @param {ShaderTrackingContext} context This transform's tracking context
 * @param {string} path Shader's absolute path
 *
 * @throws {Warning} If shader chunk was already included
 */
function checkDuplicatedImports (context, path) {
  const caller = getRecursionCaller(context);

  const chunks = context.duplicatedChunks.get(caller) ?? [];
  if (chunks.includes(path)) return;

  chunks.push(path);
  context.duplicatedChunks.set(caller, chunks);

  emitWarning(`'${path}' was included multiple times.`, {
    code: 'vite-plugin-glsl',
    detail: 'Please avoid multiple imports of the same chunk in order to avoid' +
    ` recursions and optimize your shader length.\nDuplicated import found in file '${caller}'.`
  });
}

/**
 * @function
 * @name removeSourceComments
 * @description Removes comments from shader source
 * code in order to avoid including commented chunks
 * Triple-slash comments are meant to be preserved,
 * but to avoid errors, they will be removed anyway
 * when containing import keywords or block comments
 *
 * @param {string}  source  Shader's source code
 * @param {RegExp}  pattern RegExp to import chunks
 * @param {boolean} triple  Remove triple slash comments
 *
 * @returns {string} Shader's source code without comments
 */
function removeSourceComments (source, pattern, triple = false) {
  const lines = source.split('\n');
  const comments = /\/\*|\*\//;

  for (let l = lines.length; l--; ) {
    const index = lines[l].indexOf('//');

    if (index > -1) {
      if (
        lines[l][index + 2] === '/' &&
        !comments.test(lines[l]) &&
        !pattern.test(lines[l]) &&
        !triple
      )
        continue;

      lines[l] = lines[l].slice(0, index);
    }
  }

  source = lines.join('\n');

  while (true) {
    const startBlock = source.indexOf('/*');
    const endBlock = source.indexOf('*/', startBlock);

    if (startBlock < 0 && endBlock < 0) break;

    else if (startBlock > -1 && endBlock > -1)
      source = source.slice(0, startBlock) +
        source.slice(endBlock + 2);

    else {
      const chunk = source.slice(
        startBlock * +(endBlock === -1),
        (startBlock === -1 && endBlock + 2) || void 0
      );

      const comment = startBlock === -1 && '/*' || '*/';
      const missing = startBlock === -1 && 'open' || 'clos';

      emitWarning(`Block comment was not ${missing}ed.`, {
        code: 'vite-plugin-glsl',
        detail: `Cannot find the corresponding ${missing}ing comment (${comment}) to the one in the` +
        ` chunk below.\nMake sure it's present and not commented out by a line comment:\n\n${chunk}`
      });

      break;
    }
  }

  return source;
}

/**
 * @function
 * @name checkRecursiveImports
 * @description Checks if shader dependencies
 * have caused a recursion error or warning
 * ignoring duplicate chunks if required
 *
 * @param {ShaderTrackingContext} context This transform's tracking context
 * @param {string}  path    Shader's absolute path
 * @param {string}  lowPath Shader's lowercase path
 * @param {boolean} warn    Check already included chunks
 * @param {boolean} ignore  Ignore already included chunks
 *
 * @returns {boolean | null} Import recursion has occurred
 * or chunk was ignored because of `ignore` argument
 */
function checkRecursiveImports (context, path, lowPath, warn, ignore) {
  if (context.allChunks.has(lowPath)) {
    if (ignore) return null;
    warn && checkDuplicatedImports(context, path);
  }

  return checkIncludedDependencies(context, path, path);
}

/**
 * @function
 * @name checkIncludedDependencies
 * @description Checks if included
 * chunks caused a recursion error
 *
 * @param {ShaderTrackingContext} context This transform's tracking context
 * @param {string} path Current chunk absolute path
 * @param {string} root Main shader path that imports chunks
 *
 * @returns {boolean} Included chunk started a recursion
 */
function checkIncludedDependencies (context, path, root) {
  const dependencies = context.dependentChunks.get(path);
  let recursiveDependency = false;

  if (dependencies?.includes(root)) {
    context.recursiveChunk = root;
    return true;
  }

  dependencies?.forEach(dependency => recursiveDependency ||=
    checkIncludedDependencies(context, dependency, root)
  );

  return recursiveDependency;
}

/**
 * @function
 * @name minifyShader
 * @description Minifies shader source code by
 * removing unnecessary whitespace and empty lines
 *
 * @param {string}  shader  Shader code with included chunks
 * @param {boolean} newLine Flag to require a new line for the code
 *
 * @returns {string} Minified shader's source code
 */
export function minifyShader (shader, newLine = false) {
  return shader.replace(/\\(?:\r\n|\n\r|\n|\r)|\/\*.*?\*\/|\/\/(?:\\(?:\r\n|\n\r|\n|\r)|[^\n\r])*/g, '')
    .split(/\n+/).reduce((result, line) => {
      line = line.trim().replace(/\s{2,}|\t/g, ' ');

      if (/@(vertex|fragment|compute)/.test(line) || line.endsWith('return')) line += ' ';

      if (line[0] === '#') {
        newLine && result.push('\n');
        result.push(line, '\n');
        newLine = false;
      }

      else {
        const prev = result.at(-1) ?? '';
        !line.startsWith('{') && prev.endsWith('else') && result.push(' ');
        /\w$/.test(prev) && /^\w/.test(line) && !prev.endsWith('else') && result.push(' ');

        line = line.replace(/([+-])\s+(?=\1)|(\/)\s+(?=\*)/g, '$1$2\0')
          .replace(/\s*({|}|=|,|\+|\-|\*|\/|<|>|&|\||\[|\]|\(|\)|!|;)\s*/g, '$1')
          .replace(/\0/g, ' ');

        result.push(line);
        newLine = true;
      }

      return result;
    }, []).join('').replace(/\n+/g, '\n');
}

/**
 * @function
 * @name loadChunks
 * @description Includes shader's dependencies
 * and removes comments from the source code
 *
 * @param {string}  source  Shader's source code
 * @param {string}  path    Shader's absolute path
 * @param {RegExp}  pattern RegExp to import chunks
 * @param {Options} options Shader loading config object
 * @param {ShaderTrackingContext} context This transform's tracking context
 *
 * @throws {Error} If shader chunks started a recursion loop
 *
 * @returns {string} Shader's source code without external chunks
 */
function loadChunks (source, path, pattern, options, context) {
  const unixPath = path.split(sep).join(posix.sep);

  const chunkPath = platform() === 'win32' &&
    unixPath.toLowerCase() || unixPath;

  const recursion = checkRecursiveImports(
    context,
    unixPath, chunkPath,
    options.warnDuplicatedImports,
    options.removeDuplicatedImports
  );

  if (recursion) return context.recursiveChunk;
  else if (recursion === null) return '';

  source = removeSourceComments(source, pattern);
  let directory = dirname(unixPath);
  context.allChunks.add(chunkPath);

  if (pattern.test(source)) {
    context.dependentChunks.set(unixPath, []);
    const currentDirectory = directory;
    const ext = options.defaultExtension;

    source = source.replace(pattern, (_, ...[, chunkPath]) => {
      chunkPath = chunkPath.trim().replace(/^(?:"|')?|(?:"|')?;?$/gi, '');

      if (!chunkPath.indexOf('/')) {
        const base = cwd().split(sep).join(posix.sep);
        chunkPath = base + options.root + chunkPath;
      }

      const directoryIndex = chunkPath.lastIndexOf('/');
      directory = currentDirectory;

      if (directoryIndex !== -1) {
        directory = resolve(directory, chunkPath.slice(0, directoryIndex + 1));
        chunkPath = chunkPath.slice(directoryIndex + 1, chunkPath.length);
      }

      let shader = resolve(directory, chunkPath);
      if (!extname(shader)) shader = `${shader}.${ext}`;

      const shaderPath = shader.split(sep).join(posix.sep);
      context.dependentChunks.get(unixPath)?.push(shaderPath);

      return loadChunks(
        readFileSync(shader, 'utf8'),
        shader, pattern, options, context
      );
    });
  }

  if (context.recursiveChunk) {
    const caller = getRecursionCaller(context);
    const recursiveChunk = context.recursiveChunk;

    // The context is private to this `loadShader` call and is discarded
    // together with the rejected transform, so no state can leak into
    // any subsequent conversion.
    context.recursiveChunk = '';

    throw new Error(
      `Recursion detected when importing "${recursiveChunk}" in "${caller}".`
    );
  }

  return source.trim().replace(/(\r\n|\r|\n){3,}/g, '$1\n');
}

/**
 * @function
 * @name loadShader
 * @description Iterates through all external chunks, includes them
 * into the shader's source code and optionally minifies the output
 *
 * @typedef {import('./types').LoadingOptions} Options
 * @typedef {import('./types').LoadingOutput} Output
 *
 * @param {string}  source  Shader's source code
 * @param {string}  shader  Shader's absolute path
 * @param {Options} options Configuration object to define:
 *
 *  - Shader suffix to use when no extension is specified
 *  - Warn if the same chunk was imported multiple times
 *  - Automatically remove an already imported chunk
 *  - Optional function to call with output shader
 *  - Keywords used to import shader chunks
 *  - Directory for root imports
 *  - Minify output shader code
 *
 * @returns {Promise<Output>} Loaded, parsed (and minified)
 * shader output and Map of shaders that import other chunks
 */
export default async function (source, shader, options) {
  const pattern = new RegExp(String.raw`(${
    options.importKeywords.join('|')
  })(\s+([^\s<>]+));?`, 'gi');

  // Each call owns a fresh tracking context: concurrent transforms
  // (e.g. several shader entries open in the Vite dev server) never
  // share recursion / duplicate state or dependency maps.
  const context = createTrackingContext();

  let outputShader = loadChunks(source, shader, pattern, options, context);

  options.minify && (outputShader = minifyShader(
    removeSourceComments(outputShader, pattern, true))
  );

  outputShader = await options.onComplete?.(outputShader, shader) ?? outputShader;

  return { dependentChunks: context.dependentChunks, outputShader };
}
