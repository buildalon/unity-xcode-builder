import { escape, glob, hasMagic, unescape } from 'glob';
import { Minimatch } from 'minimatch';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface GlobOptions {
    /** include directories in the results; defaults to true */
    matchDirectories?: boolean;
    /** a matched directory also matches everything under it; defaults to true */
    implicitDescendants?: boolean;
    /** follow symbolic links while searching; defaults to true */
    followSymbolicLinks?: boolean;
}

export interface Globber {
    glob(): Promise<string[]>;
}

/**
 * The part of @actions/glob these actions use, on glob v15: newline separated patterns applied in order, `!` excludes and `#` comments.
 * @actions/glob pins a minimatch with a published advisory, and its fix needs minimatch 11, which @actions/glob can't run on.
 */
export async function create(patterns: string, options: GlobOptions = {}): Promise<Globber> {
    return { glob: () => match(patterns, options) };
}

// backslashes are path separators on Windows, as in @actions/glob; elsewhere they escape
const windows = process.platform === 'win32';
// @actions/glob matches braces and extglob characters literally, and ignores case only on Windows
const matchOptions = { dot: true, nobrace: true, noext: true, nocase: windows, windowsPathsNoEscape: windows };

interface ParsedPattern {
    pattern: string;
    exclude: boolean;
}

/** each leading `!` toggles an exclude, as in @actions/glob, so `!!` includes */
function parse(patterns: string): ParsedPattern[] {
    const parsed: ParsedPattern[] = [];
    for (const raw of patterns.split(/\r?\n/)) {
        let line = raw.trim();
        if (line.length === 0 || line.startsWith('#')) { continue; }
        let exclude = false;
        while (line.startsWith('!')) {
            exclude = !exclude;
            line = line.substring(1).trim();
        }
        if (line.length === 0) { continue; }
        parsed.push({ pattern: expandHome(line), exclude });
    }
    return parsed;
}

async function match(patterns: string, options: GlobOptions): Promise<string[]> {
    const parsed = parse(patterns);
    if (!parsed.some(entry => !entry.exclude)) { return []; }
    const matchDirectories = options.matchDirectories ?? true;
    const implicitDescendants = options.implicitDescendants ?? true;
    const follow = options.followSymbolicLinks ?? true;
    // keyed case-insensitively on Windows; insertion order keeps the order of the patterns, as in @actions/glob
    const found = new Map<string, string>();
    // later patterns win, so an exclude can be undone by a later include
    for (const { pattern, exclude } of parsed) {
        if (exclude) {
            // an exclude only filters what earlier patterns found; it never searches on its own
            const excluded = excluder(pattern, implicitDescendants);
            for (const [key, file] of found) {
                if (excluded(file)) { found.delete(key); }
            }
            continue;
        }
        for (const file of await expand(pattern, implicitDescendants, follow)) {
            const key = windows ? file.toLowerCase() : file;
            if (!found.has(key)) { found.set(key, file); }
        }
    }
    const results: string[] = [];
    for (const file of found.values()) {
        // following links, a broken link is left out, as in @actions/glob
        let stats: fs.Stats;
        try {
            stats = follow ? await fs.promises.stat(file) : await fs.promises.lstat(file);
        } catch {
            continue;
        }
        if (!matchDirectories && stats.isDirectory()) { continue; }
        results.push(file);
    }
    return results;
}

/** a leading `~` is the home directory, as in @actions/glob */
function expandHome(pattern: string): string {
    if (pattern !== '~' && !pattern.startsWith('~/') && !(windows && pattern.startsWith('~\\'))) { return pattern; }
    return escape(os.homedir(), { windowsPathsNoEscape: windows }) + pattern.substring(1);
}

/** a pattern made absolute against the working directory, with forward slashes */
function absolutePattern(pattern: string): string {
    const slashed = windows ? pattern.replace(/\\/g, '/') : pattern;
    if (slashed.startsWith('/') || /^[A-Za-z]:\//.test(slashed)) { return path.posix.normalize(slashed); }
    const cwd = escape(process.cwd().replace(/\\/g, '/'), { windowsPathsNoEscape: windows });
    return path.posix.normalize(`${cwd}/${slashed}`);
}

function excluder(pattern: string, implicitDescendants: boolean): (file: string) => boolean {
    const absolute = absolutePattern(pattern);
    const matchers = (implicitDescendants ? [absolute, `${absolute}/**`] : [absolute]).map(p => new Minimatch(p, matchOptions));
    return file => {
        const slashed = file.replace(/\\/g, '/');
        return matchers.some(matcher => matcher.match(slashed));
    };
}

async function expand(pattern: string, implicitDescendants: boolean, follow: boolean): Promise<string[]> {
    const root = literalRoot(pattern);
    const globOptions = {
        ...matchOptions, absolute: true, follow,
        // following links, the search doesn't descend into a link back to a directory it came through, as in @actions/glob
        ignore: follow ? cycleGuard(root) : undefined
    };
    const searchPatterns = implicitDescendants ? [pattern, `${pattern}/**`] : [pattern];
    // sorted within a pattern, so the order doesn't depend on the file system
    const matches = (await glob(searchPatterns, globOptions)).map(file => path.resolve(file)).sort();
    if (follow) { return matches; }
    // without following links, nothing under a symlinked directory matches, though the link itself still can
    const results: string[] = [];
    for (const file of matches) {
        if (!(await underSymlink(root, file))) { results.push(file); }
    }
    return results;
}

interface WalkedPath {
    parent?: WalkedPath;
    fullpath(): string;
    realpathSync(): { fullpath(): string } | undefined;
}

function isWithin(root: string, file: string): boolean {
    const relative = path.relative(root, file);
    return relative === '' || !(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
}

function cycleGuard(root: string) {
    const realpaths = new Map<WalkedPath, string | null>();
    const realpath = (walked: WalkedPath) => {
        if (!realpaths.has(walked)) {
            const real = walked.realpathSync()?.fullpath() ?? null;
            realpaths.set(walked, real && windows ? real.toLowerCase() : real);
        }
        return realpaths.get(walked);
    };
    return {
        ignored: () => false,
        childrenIgnored: (walked: WalkedPath) => {
            const own = realpath(walked);
            if (!own) { return false; }
            // only directories the search came through count, from its root down
            for (let parent = walked.parent; parent && isWithin(root, parent.fullpath()); parent = parent.parent) {
                if (realpath(parent) === own) { return true; }
            }
            return false;
        }
    };
}

/** the directories from the search root down to the parent of a match, or none when the match is outside the root */
function parentChain(root: string, file: string): string[] {
    const relative = path.relative(root, file);
    if (relative === '' || !isWithin(root, file)) { return []; }
    const chain = [root];
    for (const segment of relative.split(path.sep).slice(0, -1)) {
        chain.push(path.join(chain[chain.length - 1], segment));
    }
    return chain;
}

/** the leading part of a pattern without wildcards, where the search starts */
function literalRoot(pattern: string): string {
    const segments = pattern.split(windows ? /[\\/]/ : /\//);
    const literal: string[] = [];
    for (const segment of segments) {
        if (hasMagic(segment, { nobrace: true, noext: true, windowsPathsNoEscape: windows })) { break; }
        literal.push(segment);
    }
    return path.resolve(unescape(literal.join('/') || '.', { windowsPathsNoEscape: windows }));
}

async function underSymlink(root: string, file: string): Promise<boolean> {
    for (const directory of parentChain(root, file)) {
        try {
            if ((await fs.promises.lstat(directory)).isSymbolicLink()) { return true; }
        } catch {
            return true;
        }
    }
    return false;
}
