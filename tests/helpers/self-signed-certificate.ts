import { commandOutput } from "./command-output.ts";
import { readFile, rm } from "node:fs/promises";
import { makeTempDir } from "./temp.ts";
/** A fresh RSA key and self-signed X.509 certificate (PEM), made with `openssl`. */
export async function selfSignedCertificate(
  commonName = "bakery-test",
): Promise<{ privateKey: string; certificate: string }> {
  const dir = await makeTempDir({ prefix: "bakery-cert-" });
  try {
    const output = await commandOutput("openssl", {
      args: [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        `${dir}/key.pem`,
        "-out",
        `${dir}/cert.pem`,
        "-days",
        "2",
        "-subj",
        `/CN=${commonName}`,
      ],
    });
    if (!output.success) {
      throw new Error(new TextDecoder().decode(output.stderr));
    }
    return {
      privateKey: await readFile(`${dir}/key.pem`, "utf8"),
      certificate: await readFile(`${dir}/cert.pem`, "utf8"),
    };
  } finally {
    await rm(dir, { recursive: true });
  }
}
