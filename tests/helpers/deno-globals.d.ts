declare namespace Deno {
  type Signal = string;
  type Bytes = Uint8Array<ArrayBuffer>;

  interface FileInfo {
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
    size: number;
    mtime: Date | null;
    atime: Date | null;
    birthtime: Date | null;
    mode: number | null;
    uid: number | null;
    gid: number | null;
    ino: number | null;
    dev: number | null;
    nlink: number | null;
  }

  interface DirEntry {
    name: string;
    isFile: boolean;
    isDirectory: boolean;
    isSymlink: boolean;
  }

  interface MakeTempOptions {
    dir?: string;
    prefix?: string;
    suffix?: string;
  }

  interface MkdirOptions {
    recursive?: boolean;
    mode?: number;
  }

  interface RemoveOptions {
    recursive?: boolean;
  }

  interface WriteFileOptions {
    append?: boolean;
    create?: boolean;
    createNew?: boolean;
    mode?: number;
    signal?: AbortSignal;
  }

  interface OpenOptions {
    read?: boolean;
    write?: boolean;
    append?: boolean;
    truncate?: boolean;
    create?: boolean;
    createNew?: boolean;
    mode?: number;
  }

  const SeekMode: { Start: 0; Current: 1; End: 2 };
  type SeekMode = 0 | 1 | 2;

  class FsFile implements Disposable {
    readonly readable: ReadableStream<Bytes>;
    readonly writable: WritableStream<Uint8Array>;
    read(buffer: Uint8Array): Promise<number | null>;
    readSync(buffer: Uint8Array): number | null;
    write(data: Uint8Array): Promise<number>;
    writeSync(data: Uint8Array): number;
    seek(offset: number | bigint, whence: SeekMode): Promise<number>;
    seekSync(offset: number | bigint, whence: SeekMode): number;
    stat(): Promise<FileInfo>;
    statSync(): FileInfo;
    truncate(length?: number): Promise<void>;
    truncateSync(length?: number): void;
    sync(): Promise<void>;
    syncSync(): void;
    datasync(): Promise<void>;
    datasyncSync(): void;
    close(): void;
    [Symbol.dispose](): void;
  }

  interface NetAddr {
    transport: "tcp" | "udp";
    hostname: string;
    port: number;
  }

  interface UnixAddr {
    transport: "unix" | "unixpacket";
    path: string;
  }

  type Addr = NetAddr | UnixAddr;

  interface Conn<A extends Addr = Addr> extends Disposable {
    readonly localAddr: A;
    readonly remoteAddr: A;
    readonly readable: ReadableStream<Bytes>;
    readonly writable: WritableStream<Uint8Array>;
    read(buffer: Uint8Array): Promise<number | null>;
    write(data: Uint8Array): Promise<number>;
    closeWrite(): Promise<void>;
    close(): void;
    ref(): void;
    unref(): void;
    [Symbol.dispose](): void;
  }

  type TcpConn = Conn<NetAddr>;

  interface Listener<C extends Conn = Conn, A extends Addr = Addr>
    extends AsyncIterable<C>, Disposable {
    readonly addr: A;
    accept(): Promise<C>;
    close(): void;
    ref(): void;
    unref(): void;
  }

  interface ListenOptions {
    hostname?: string;
    port: number;
    transport?: "tcp";
  }

  interface ConnectOptions {
    hostname?: string;
    port: number;
    transport?: "tcp";
  }

  interface ServeHandlerInfo {
    remoteAddr: NetAddr;
    completed: Promise<void>;
  }

  type ServeHandler = (
    request: Request,
    info: ServeHandlerInfo,
  ) => Response | Promise<Response>;

  interface ServeTcpOptions {
    hostname?: string;
    port?: number;
    signal?: AbortSignal;
    reusePort?: boolean;
    onError?: (error: unknown) => Response | Promise<Response>;
    onListen?: (localAddr: NetAddr) => void;
  }

  interface HttpServer<A extends Addr = Addr> extends AsyncDisposable {
    readonly addr: A;
    readonly finished: Promise<void>;
    shutdown(): Promise<void>;
    ref(): void;
    unref(): void;
  }

  interface ServeTlsOptions extends ServeTcpOptions {
    cert: string;
    key: string;
  }

  function serve(handler: ServeHandler): HttpServer<NetAddr>;
  function serve(
    options: ServeTcpOptions | ServeTlsOptions,
    handler: ServeHandler,
  ): HttpServer<NetAddr>;
  function serve(
    options: (ServeTcpOptions | ServeTlsOptions) & { handler: ServeHandler },
  ): HttpServer<NetAddr>;

  function listen(options: ListenOptions): Listener<TcpConn, NetAddr>;
  function connect(options: ConnectOptions): Promise<TcpConn>;
  function connectTls(options: ConnectOptions): Promise<TcpConn>;
  function upgradeWebSocket(
    request: Request,
    options?: { protocol?: string },
  ): { socket: WebSocket; response: Response };

  interface CommandOptions {
    args?: string[];
    cwd?: string | URL;
    clearEnv?: boolean;
    env?: Record<string, string>;
    stdin?: "piped" | "inherit" | "null";
    stdout?: "piped" | "inherit" | "null";
    stderr?: "piped" | "inherit" | "null";
    signal?: AbortSignal;
  }

  interface CommandStatus {
    success: boolean;
    code: number;
    signal: Signal | null;
  }

  interface CommandOutput extends CommandStatus {
    readonly stdout: Bytes;
    readonly stderr: Bytes;
  }

  class ChildProcess implements AsyncDisposable {
    readonly pid: number;
    readonly stdin: WritableStream<Uint8Array>;
    readonly stdout: ReadableStream<Bytes>;
    readonly stderr: ReadableStream<Bytes>;
    readonly status: Promise<CommandStatus>;
    output(): Promise<CommandOutput>;
    kill(signal?: Signal): void;
    ref(): void;
    unref(): void;
    [Symbol.asyncDispose](): Promise<void>;
  }

  class Command {
    constructor(command: string | URL, options?: CommandOptions);
    output(): Promise<CommandOutput>;
    outputSync(): CommandOutput;
    spawn(): ChildProcess;
  }

  interface StandardStream {
    write(data: Uint8Array): Promise<number>;
    readonly writable: WritableStream<Uint8Array>;
  }

  const stdout: StandardStream;
  const stderr: StandardStream;

  const env: {
    get(name: string): string | undefined;
    set(name: string, value: string): void;
    delete(name: string): void;
    has(name: string): boolean;
    toObject(): Record<string, string>;
  };

  const args: string[];
  const pid: number;
  const ppid: number;
  const build: { os: string; arch: string };
  const version: { deno: string; v8: string; typescript: string };

  namespace errors {
    class NotFound extends Error {}
    class AlreadyExists extends Error {}
    class PermissionDenied extends Error {}
    class NotCapable extends Error {}
    class AddrInUse extends Error {}
    class AddrNotAvailable extends Error {}
    class NotADirectory extends Error {}
    class Busy extends Error {}
  }

  interface PermissionDescriptor {
    name: string;
    command?: string;
  }

  interface PermissionStatus {
    state: "granted" | "prompt" | "denied";
  }

  const permissions: {
    querySync(descriptor: PermissionDescriptor): PermissionStatus;
    query(descriptor: PermissionDescriptor): Promise<PermissionStatus>;
  };

  function cwd(): string;
  function chdir(path: string | URL): void;
  function uid(): number | null;
  function gid(): number | null;
  function execPath(): string;
  function exit(code?: number): never;
  function kill(pid: number, signal?: Signal): void;
  function hostname(): string;
  function inspect(value: unknown, options?: object): string;
  function memoryUsage(): {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
  };
  function resolveDns(name: string, recordType: string): Promise<string[]>;
  function addSignalListener(signal: Signal, handler: () => void): void;
  function removeSignalListener(signal: Signal, handler: () => void): void;

  function readTextFile(
    path: string | URL,
    options?: { signal?: AbortSignal },
  ): Promise<string>;
  function readTextFileSync(path: string | URL): string;
  function readFile(path: string | URL): Promise<Bytes>;
  function readFileSync(path: string | URL): Bytes;
  function writeTextFile(
    path: string | URL,
    data: string,
    options?: WriteFileOptions,
  ): Promise<void>;
  function writeTextFileSync(
    path: string | URL,
    data: string,
    options?: WriteFileOptions,
  ): void;
  function writeFile(
    path: string | URL,
    data: Uint8Array | ReadableStream<Bytes>,
    options?: WriteFileOptions,
  ): Promise<void>;
  function writeFileSync(
    path: string | URL,
    data: Uint8Array,
    options?: WriteFileOptions,
  ): void;
  function mkdir(path: string | URL, options?: MkdirOptions): Promise<void>;
  function mkdirSync(path: string | URL, options?: MkdirOptions): void;
  function remove(path: string | URL, options?: RemoveOptions): Promise<void>;
  function removeSync(path: string | URL, options?: RemoveOptions): void;
  function rename(from: string | URL, to: string | URL): Promise<void>;
  function renameSync(from: string | URL, to: string | URL): void;
  function copyFile(from: string | URL, to: string | URL): Promise<void>;
  function copyFileSync(from: string | URL, to: string | URL): void;
  function chmod(path: string | URL, mode: number): Promise<void>;
  function chmodSync(path: string | URL, mode: number): void;
  function symlink(
    target: string | URL,
    path: string | URL,
    options?: { type?: "file" | "dir" },
  ): Promise<void>;
  function symlinkSync(
    target: string | URL,
    path: string | URL,
    options?: { type?: "file" | "dir" },
  ): void;
  function link(from: string, to: string): Promise<void>;
  function linkSync(from: string, to: string): void;
  function readLink(path: string | URL): Promise<string>;
  function utime(
    path: string | URL,
    atime: number | Date,
    mtime: number | Date,
  ): Promise<void>;
  function utimeSync(
    path: string | URL,
    atime: number | Date,
    mtime: number | Date,
  ): void;
  function realPath(path: string | URL): Promise<string>;
  function realPathSync(path: string | URL): string;
  function stat(path: string | URL): Promise<FileInfo>;
  function statSync(path: string | URL): FileInfo;
  function lstat(path: string | URL): Promise<FileInfo>;
  function lstatSync(path: string | URL): FileInfo;
  function readDir(path: string | URL): AsyncIterable<DirEntry>;
  function readDirSync(path: string | URL): Iterable<DirEntry>;
  function makeTempDir(options?: MakeTempOptions): Promise<string>;
  function makeTempDirSync(options?: MakeTempOptions): string;
  function makeTempFile(options?: MakeTempOptions): Promise<string>;
  function makeTempFileSync(options?: MakeTempOptions): string;
  function open(path: string | URL, options?: OpenOptions): Promise<FsFile>;
  function openSync(path: string | URL, options?: OpenOptions): FsFile;
}
