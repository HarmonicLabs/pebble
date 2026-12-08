import { getAbsolutePath, getEnvRelativePath, toCompilerPath } from "../getAbsolutePath";

describe("getAbsolutePath", () => {

    function testPath( relative: string, absolute: string, expected: string | undefined ) {
        test(`${relative} from ${absolute} should return ${expected}`, () => {
            const result = getAbsolutePath( relative, absolute );
            expect( result ).toEqual( expected );
        });
    }

    testPath("./c", "/a/b.pebble", "/a/c.pebble");
    testPath("../c", "/a/b.pebble", "/c.pebble");
    testPath("../../c", "/a/b.pebble", undefined);

    testPath("././c", "/a/b.pebble", "/a/c.pebble");

    describe("from root", () => {
        testPath("./c", "/", "/c.pebble");
        testPath("../c", "/", undefined);
        testPath("/a/b.pebble", "/", "/a/b.pebble");

        describe("single dot", () => {
            //*
            testPath("./a/./b/./c", "/", "/a/b/c.pebble");
            testPath("./a/b/././c", "/", "/a/b/c.pebble");
            testPath("./a/b/c/.", "/", "/a/b/c.pebble");
            testPath("./././a/b/c", "/", "/a/b/c.pebble");
            testPath("./a/././b/././c", "/", "/a/b/c.pebble");
            //*/
            
            // final `./` tells us that `c` is a directory
            testPath("./a/b/c/./", "/", "/a/b/c/index.pebble");
            testPath("./a/./b/./c/./", "/", "/a/b/c/index.pebble");
            
            testPath("./a/../b/c", "/", "/b/c.pebble");
            /*
        
            testPath("../../a/b/c", "../../a/b/c");
            testPath(".././../a/b/c", "../../a/b/c");
            testPath("../../a/./b/c", "../../a/b/c");
    
    
            //*/
        })
    });

    // the importing file's path as Node.js gives it on Windows; the result opens there too
    describe("from a Windows path", () => {
        testPath("./c", "C:\\a\\b.pebble", "C:/a/c.pebble");
        testPath("./c", "C:/a/b.pebble", "C:/a/c.pebble");
        testPath("./lib/c.pebble", "C:\\a\\b.pebble", "C:/a/lib/c.pebble");
        testPath("../c", "C:\\a\\b.pebble", "C:/c.pebble");
        testPath("./c/", "D:\\a\\b.pebble", "D:/a/c/index.pebble");

        // nothing is above the drive
        testPath("../../c", "C:\\a\\b.pebble", undefined);
        testPath("../c", "C:\\b.pebble", undefined);

        // a directory named like a drive is a directory
        testPath("./c", "/C:/a/b.pebble", "/C:/a/c.pebble");
    });
});

describe("getEnvRelativePath", () => {

    function testPath( file: string, root: string, expected: string | undefined ) {
        test(`${file} in ${root} should return ${expected}`, () => {
            expect( getEnvRelativePath( file, root ) ).toEqual( expected );
        });
    }

    testPath("./src/index.pebble", "/home/me/project", "/home/me/project/src/index.pebble");
    testPath("src/index.pebble", "/home/me/project/", "/home/me/project/src/index.pebble");
    testPath("/elsewhere/index.pebble", "/home/me/project", "/elsewhere/index.pebble");

    // it was "C:\Users\me\project//C:\Users\me\project/src/index.pebble"
    describe("a Windows root", () => {
        testPath("./src/index.pebble", "C:\\Users\\me\\project", "C:/Users/me/project/src/index.pebble");
        testPath("./src/index.pebble", "C:\\Users\\me\\project\\", "C:/Users/me/project/src/index.pebble");
        testPath("./src/index.pebble", "C:/Users/me/project", "C:/Users/me/project/src/index.pebble");
        testPath("src/index.pebble", "D:\\a\\pebble\\examples\\uplc-cape", "D:/a/pebble/examples/uplc-cape/src/index.pebble");

        // a file given by its own path is that file, wherever the root is
        testPath("C:\\Users\\me\\project\\src\\a.test.pebble", "C:\\Users\\me\\project", "C:/Users/me/project/src/a.test.pebble");
        testPath("D:\\other\\a.pebble", "C:\\Users\\me\\project", "D:/other/a.pebble");
    });
});

describe("toCompilerPath", () => {

    test("a Windows path is separated by `/`", () => {
        expect( toCompilerPath( "C:\\a\\b\\c.pebble" ) ).toEqual( "C:/a/b/c.pebble" );
        expect( toCompilerPath( "c:\\a/b\\c.pebble" ) ).toEqual( "c:/a/b/c.pebble" );
        expect( toCompilerPath( "C:/a/b/c.pebble" ) ).toEqual( "C:/a/b/c.pebble" );
    });

    test("any other path is returned as it is", () => {
        expect( toCompilerPath( "/a/b/c.pebble" ) ).toEqual( "/a/b/c.pebble" );
        expect( toCompilerPath( "./a/b" ) ).toEqual( "./a/b" );
        // on POSIX systems a `\` is a character of the name
        expect( toCompilerPath( "/a/b\\c.pebble" ) ).toEqual( "/a/b\\c.pebble" );
    });
});