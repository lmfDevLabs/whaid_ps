import {readFileSync, realpathSync, readdirSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
import {execFileSync} from "node:child_process";
import {initializeApp} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";

// Uses the already authenticated Firebase CLI session; no private keys on disk.
const project = "whaid-public-site-dd23f";
const uid = "blog-publisher-carlos-talero";
const signer = `firebase-adminsdk-fbsvc@${project}.iam.gserviceaccount.com`;
const resource = `https://iam.googleapis.com/v1/projects/${project}/serviceAccounts/${signer}`;
const role = "roles/iam.serviceAccountTokenCreator";

const jsonRequest = async (url, token, body) => {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {"Authorization": `Bearer ${token}`, "Content-Type": "application/json"},
    ...(body ? {body: JSON.stringify(body)} : {}),
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${data.error?.message || "Request failed"}`);
  return data;
};

let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    interrupted = true;
    process.exitCode = signal === "SIGINT" ? 130 : 143;
    console.error("Interrumpiendo; esperando a retirar el permiso temporal.");
  });
}
const checkInterrupted = () => {
  if (interrupted) throw new Error("Token generation interrupted.");
};

const main = async () => {
  let candidates;
  if (process.env.FIREBASE_CLI_PATH) {
    candidates = [process.env.FIREBASE_CLI_PATH];
  } else {
    try {
      candidates = execFileSync("which", ["-a", "firebase"], {encoding: "utf8"}).trim().split("\n");
    } catch {
      candidates = [];
    }
    // A standalone Firebase binary cannot expose the CLI's Node modules.
    // Also consider npm installations managed by nvm on this machine.
    const versions = join(process.env.NVM_DIR || join(homedir(), ".nvm"), "versions/node");
    try {
      candidates.push(...readdirSync(versions).map((version) => join(versions, version, "bin/firebase")));
    } catch {/* nvm is optional */}
  }
  let clientId;
  let clientSecret;
  for (const path of candidates) {
    try {
      const cliRequire = createRequire(realpathSync(path));
      const api = cliRequire("../api.js");
      if (typeof api.clientId === "string" && typeof api.clientSecret === "string") {
        ({clientId, clientSecret} = api);
        break;
      }
    } catch {/* Try the next npm-installed Firebase CLI. */}
  }
  if (!clientId || !clientSecret) throw new Error("Requires npm-installed firebase-tools. Set FIREBASE_CLI_PATH to its executable.");
  // Firebase CLI's OAuth client is public; the refresh token stays in memory.
  const config = JSON.parse(readFileSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "configstore/firebase-tools.json"), "utf8"));
  if (!config.user?.email || !config.tokens?.refresh_token) throw new Error("Run firebase login first.");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: {"Content-Type": "application/x-www-form-urlencoded"},
    body: new URLSearchParams({grant_type: "refresh_token", refresh_token: config.tokens.refresh_token, client_id: clientId, client_secret: clientSecret}),
    signal: AbortSignal.timeout(30000),
  });
  const session = await response.json();
  if (!response.ok || !session.access_token) throw new Error(`Firebase CLI login needs renewal: ${session.error || response.status}`);
  const token = session.access_token;
  const app = initializeApp({projectId: project, serviceAccountId: signer, credential: {
    getAccessToken: async () => ({access_token: token, expires_in: session.expires_in}),
  }});
  const auth = getAuth(app);
  const user = await auth.getUser(uid);
  if (user.disabled || user.customClaims?.blogPublisher !== true) throw new Error("Publisher disabled or missing blogPublisher permission.");

  const member = `user:${config.user.email}`;
  const changeBinding = async (add) => {
    const policy = await jsonRequest(`${resource}:getIamPolicy`, token, {options: {requestedPolicyVersion: 3}});
    policy.bindings ||= [];
    const binding = policy.bindings.find((item) => item.role === role && !item.condition);
    if (add) {
      if (binding?.members.includes(member)) return false;
      if (binding) binding.members.push(member);
      else policy.bindings.push({role, members: [member]});
    } else {
      if (!binding?.members.includes(member)) return false;
      binding.members = binding.members.filter((item) => item !== member);
      policy.bindings = policy.bindings.filter((item) => item.members.length);
    }
    await jsonRequest(`${resource}:setIamPolicy`, token, {policy});
    return true;
  };

  let added = false;
  let idToken;
  let cleanupError;
  try {
    checkInterrupted();
    added = await changeBinding(true);
    if (added) console.error("Permiso temporal de firma aplicado; se retirará al terminar.");
    let customToken;
    for (let attempt = 0; attempt < 84; attempt++) {
      checkInterrupted();
      try {
        customToken = await auth.createCustomToken(uid);
        break;
      } catch (error) {
        if (error.code !== "auth/insufficient-permission" || attempt === 83) throw error;
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
    const config = await jsonRequest(`https://firebase.googleapis.com/v1beta1/projects/${project}/webApps/1:99533939206:web:44a424e5e3a49dbcbc9987/config`, token);
    const login = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(config.apiKey)}`, {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({token: customToken, returnSecureToken: true}),
      signal: AbortSignal.timeout(30000),
    });
    const result = await login.json();
    if (!login.ok || !result.idToken) throw new Error(`Firebase sign-in failed: ${result.error?.message || login.status}`);
    idToken = result.idToken;
  } finally {
    if (added) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await changeBinding(false);
          console.error("Permiso temporal de firma retirado.");
          break;
        } catch (error) {
          if (attempt === 2) {
            cleanupError = new Error(`No se pudo retirar el permiso temporal: ${error.message}`);
            console.error(cleanupError.message);
            process.exitCode = 1;
          }
        }
      }
    }
  }
  if (cleanupError) throw cleanupError;
  checkInterrupted();
  // stdout contains only the requested ID token, suitable for shell capture.
  process.stdout.write(`${idToken}\n`);
};

main().catch((error) => {
  console.error(error.code || "BLOG_TOKEN_FAILED", error.message);
  process.exitCode = 1;
});
