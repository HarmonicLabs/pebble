import { extension, PATH_DELIMITER } from "../../common";

/**
 * Gets the directory part of a path
 */
function getDirectoryPath(path: string): string {
    const lastSlashIndex = path.lastIndexOf(PATH_DELIMITER);
    return lastSlashIndex >= 0 ? path.slice(0, lastSlashIndex + 1) : PATH_DELIMITER;
}

/**
 * Splits a path into segments
 */
function splitPath(path: string): string[] {
    return path.split(PATH_DELIMITER).filter(segment => segment !== '');
}

/**
 * Joins path segments into a normalized path
 *
 * @param fromDrive the first segment is a Windows drive (`C:`): the path starts there, not at `/`
 */
function joinPath(segments: string[], fromDrive: boolean = false): string {
    if (fromDrive) return segments.length > 1 ? segments.join(PATH_DELIMITER) : segments.join(PATH_DELIMITER) + PATH_DELIMITER;
    return segments.length > 0 ? PATH_DELIMITER + segments.join(PATH_DELIMITER) : PATH_DELIMITER;
}

/** a Windows path that starts at a drive: `C:\a\b`, `C:/a/b` */
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const WINDOWS_SEPARATOR = "\\";

/*
 * A Windows path is read with either separator, and the paths made from it are written with
 * its own: `C:\project\src\lib.pebble` from `C:\project\src\index.pebble`, the spelling
 * Node.js gives there, so a tool finds its files under the names it knows them by. Any other
 * path is left as it is: in a POSIX file name a `\` is a character like any other.
 */

/** `\` for a Windows path written with it, `/` for every other path */
function separatorOf( path: string ): string
{
    return WINDOWS_DRIVE_PATH.test( path ) && path.includes( WINDOWS_SEPARATOR ) ? WINDOWS_SEPARATOR : PATH_DELIMITER;
}

/** a Windows path with `/` for each separator */
function withSlashes( path: string ): string
{
    return WINDOWS_DRIVE_PATH.test( path ) ? path.split( WINDOWS_SEPARATOR ).join( PATH_DELIMITER ) : path;
}

/** a path separated by `/`, written with `separator` */
function withSeparator( path: string, separator: string ): string
{
    return separator === PATH_DELIMITER ? path : path.split( PATH_DELIMITER ).join( separator );
}

function getPathExtension(path: string): string | undefined {
    const lastDotIndex = path.lastIndexOf('.');
    if (lastDotIndex === -1) {
        return undefined; // No extension found
    }
    const extension = path.slice(lastDotIndex).trimEnd();
    
    if (extension.includes(PATH_DELIMITER)) {
        return undefined; // Dot in the name of a directory
    }

    if (extension.length === 0 || extension === ".") return undefined;

    return extension;
}

/**
 * Adds extension if needed
 */
function addExtension(path: string, endsWithSlash: boolean): string {
    path = path.trim();
    
    // If path already has an extension, return it as is
    if (typeof getPathExtension(path) === "string") return path;
    
    // If the path ends with a slash or the original relative path ended with a slash,
    // append 'index' + extension
    if (path.endsWith(PATH_DELIMITER) || endsWithSlash) {
        // Ensure path ends with a slash
        if (!path.endsWith(PATH_DELIMITER)) {
            path += PATH_DELIMITER;
        }
        return path + 'index' + extension;
    }
    
    // Otherwise just add the extension
    return path + extension;
}

export function isAbsolutePath( path: string ): boolean
{
    // Support both Unix (/) and Windows (C:/, D:/) absolute paths
    return path.startsWith( PATH_DELIMITER ) || /^[A-Za-z]:[\\/]/.test( path );
}

export function getEnvRelativePath( filePath: string, projectRoot: string ): string | undefined
{
    if(!(
        typeof filePath === 'string' &&
        typeof projectRoot === 'string'
    )) return undefined;

    // a Windows root (`C:\project`) with one separator, its own: the paths under it are
    // written with it too, and so start with the root
    projectRoot = projectRoot.trim();
    const separator = separatorOf( projectRoot );
    projectRoot = withSeparator( withSlashes( projectRoot ), separator );
    if( !projectRoot.endsWith( separator ) ) projectRoot += separator;


    if( isAbsolutePath( filePath ) ) return filePath;

    filePath = getAbsolutePath( filePath.trim(), projectRoot )!;
    if( !filePath ) return undefined;

    return filePath.startsWith( projectRoot ) ? filePath : projectRoot + filePath;
}

/**
 * Takes a relative path and an absolute path, and returns the absolute path
 * corresponding to the relative path starting from the absolute path.
 * Returns undefined if the relative path goes beyond the root directory.
 * 
 * @example
 * getAbsolutePath("./c","/a/b.pebble") // returns "/a/c.pebble"
 * getAbsolutePath("../c","/a/b.pebble") // returns "/c.pebble"
 * getAbsolutePath("../../c", "/a/b.pebble") // returns undefined
 * getAbsolutePath("./c", "C:\\a\\b.pebble") // returns "C:\\a\\c.pebble"
 * getAbsolutePath("./c", "C:/a/b.pebble") // returns "C:/a/c.pebble"
 * getAbsolutePath("../../c", "C:\\a\\b.pebble") // returns undefined
 */
export function getAbsolutePath(relativePath: string, absolutePath: string): string | undefined {
    if (!absolutePath || typeof absolutePath !== 'string') {
        return undefined;
    }

    // a Windows path keeps its drive as the first segment (nothing goes above it), and the
    // result is written with its separator
    const fromDrive = WINDOWS_DRIVE_PATH.test(absolutePath);
    const separator = separatorOf(absolutePath);
    absolutePath = withSlashes(absolutePath);
    const rootSegments = fromDrive ? 1 : 0;

    // Check if the relative path ends with a directory separator
    const endsWithSlash = relativePath.endsWith(PATH_DELIMITER) || relativePath.endsWith('./');
    
    // Get the directory containing the absolute path
    const baseDir = getDirectoryPath(absolutePath);
    
    // Split paths into segments
    const baseSegments = splitPath(baseDir);
    const relativeSegments = splitPath(relativePath);
    
    // Process relative path segments
    const resultSegments = [...baseSegments];
    
    for (const segment of relativeSegments) {
        if (segment === '.') {
            // Current directory - do nothing
            continue;
        } else if (segment === '..') {
            // Go up one directory
            if (resultSegments.length === rootSegments) {
                // Attempting to go beyond root directory
                return undefined;
            }
            resultSegments.pop();
        } else {
            // Regular directory or file
            resultSegments.push(segment);
        }
    }
    
    // Join segments to form the result path
    let result = joinPath(resultSegments, fromDrive);
    
    // Add extension from the original file if needed
    result = addExtension(result, endsWithSlash);

    return withSeparator(result, separator);
}