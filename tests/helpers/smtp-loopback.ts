import { type AddressInfo, createServer, type Socket } from "node:net";

const encoder = new TextEncoder();

export type ReceivedMail = Readonly<{
  subject: string;
  text: string | undefined;
  html: string | undefined;
  longestLine: number;
}>;

const utf8 = (base64: string) =>
  new TextDecoder().decode(
    Uint8Array.from(atob(base64.replace(/\s+/g, "")), (c) => c.charCodeAt(0)),
  );

export function readMail(data: string): ReceivedMail {
  const parts = new Map<string, string>();
  for (
    const [, type, body] of data.matchAll(
      /Content-Type: (text\/\w+); charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/g,
    )
  ) parts.set(type, utf8(body));
  const folded = /\r\nSubject: ((?:[^\r\n]|\r\n )*)/.exec(data)?.[1] ?? "";
  const subject = folded.split("\r\n ").map((word) => {
    const encoded = /^=\?UTF-8\?B\?(.*)\?=$/.exec(word);
    return encoded ? utf8(encoded[1]) : word;
  }).join("");
  return {
    subject,
    text: parts.get("text/plain"),
    html: parts.get("text/html"),
    longestLine: Math.max(...data.split("\r\n").map((line) => line.length)),
  };
}

export type SmtpScript = {
  auth?: string;
  mailFrom?: string;
  silent?: boolean;
};

export async function serveSmtp(script: SmtpScript = {}) {
  const received: string[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    if (script.silent) {
      void held.then(() => socket.destroy());
      return;
    }
    const send = (text: string) => socket.write(encoder.encode(`${text}\r\n`));
    const decoder = new TextDecoder();
    let buffer = "";
    let inData = false;
    send("220 fixture ESMTP");
    socket.on("data", (chunk: Uint8Array) => {
      buffer += decoder.decode(chunk, { stream: true });
      for (;;) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          received.push(`DATA:${buffer.slice(0, end)}`);
          buffer = buffer.slice(end + 5);
          inData = false;
          send("250 queued");
          continue;
        }
        const newline = buffer.indexOf("\r\n");
        if (newline === -1) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 2);
        received.push(line);
        if (line.startsWith("EHLO")) {
          send("250-fixture\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME");
        } else if (line === "STARTTLS") {
          send("454 TLS not available");
        } else if (line.startsWith("AUTH PLAIN")) {
          send(script.auth ?? "235 ok");
        } else if (line.startsWith("MAIL FROM")) {
          send(script.mailFrom ?? "250 ok");
        } else if (line.startsWith("RCPT TO")) {
          send("250 ok");
        } else if (line === "DATA") {
          inData = true;
          send("354 go");
        } else if (line === "QUIT") {
          socket.end("221 bye\r\n");
          return;
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    received,
    connections: () => connections,
    close: async () => {
      release();
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve())
      );
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
