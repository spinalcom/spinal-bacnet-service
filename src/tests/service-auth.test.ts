/* Accès au service BACnet : preuve mutuelle de la clé, modes off / warn / required, fichier de clé. */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AUTH_CHALLENGE_EVENT, AUTH_HELLO_EVENT, AUTH_PROOF_EVENT, AUTH_RESULT_EVENT, authenticateToService, authModeOf, defaultKeyFile, loadServiceKey, newNonce, proofOf, ServiceAuthenticator, ServiceAuthMode } from "../utils/serviceAuth";

const KEY = "a".repeat(64);
const OTHER = "b".repeat(64);
const PORT = 47810;
mock.method(console, "warn", () => undefined);
mock.method(console, "error", () => undefined);
mock.method(console, "log", () => undefined);

/** relie un organ et un service sans réseau */
function link(server: ServiceAuthenticator, socket: object, spy: (event: string, data: any) => any = (_e, d) => d) {
	const listeners = new Map<string, Set<(data: any) => void>>();
	const toClient = (event: string, data: any) => setImmediate(() => listeners.get(event)?.forEach((l) => l(spy(event, data))));
	return {
		on: (event: string, l: any) => (listeners.get(event) || listeners.set(event, new Set()).get(event)!).add(l),
		off: (event: string, l: any) => listeners.get(event)?.delete(l),
		emit: (event: string, data: any) => {
			const sent = spy(event, data);
			if (event === AUTH_HELLO_EVENT) server.hello(socket, sent, toClient);
			if (event === AUTH_PROOF_EVENT) server.proof(socket, sent, toClient);
		},
	};
}
const connect = async (serverMode: ServiceAuthMode, serverKey: string, clientMode: ServiceAuthMode, clientKey: string, extra: any = {}) => {
	const server = new ServiceAuthenticator(serverMode, PORT, () => serverKey);
	const socket = {};
	const warnings: string[] = [];
	const result = await authenticateToService(link(server, socket, extra.spy), { port: extra.port ?? PORT, clientId: "organ", mode: clientMode, timeoutMs: 100, loadKey: () => clientKey, warn: (m) => warnings.push(m) }).catch((e) => e.message as string);
	return { result, allowed: server.allows(socket), warnings, status: server.status() };
};

test("même clé : accès accordé dans tous les modes, sans avertissement, et la clé n'est jamais envoyée", async () => {
	const seen: string[] = [];
	for (const mode of ["warn", "required"] as const) {
		const r = await connect(mode, KEY, mode, KEY, { spy: (e: string, d: any) => (seen.push(e + JSON.stringify(d)), d) });
		assert.deepEqual([r.result, r.allowed, r.warnings.length, r.status.unauthenticated], [true, true, 0, []]);
	}
	assert.ok(seen.length === 8 && seen.every((m) => !m.includes(KEY)));
});

test("clé différente : signalée en mode warn, refusée des deux côtés en mode required", async () => {
	const warn = await connect("warn", KEY, "warn", OTHER);
	assert.deepEqual([warn.result, warn.allowed, warn.warnings.length, warn.status.unauthenticated], [false, true, 1, ["organ"]]);
	const refusedByService = await connect("required", KEY, "warn", OTHER);
	assert.match(String(refusedByService.result), /accès refusé/);
	assert.equal(refusedByService.allowed, false);
	assert.match(String((await connect("warn", KEY, "required", OTHER)).result), /n'a pas prouvé/, "faux service refusé par l'organ");
});

test("échange relayé depuis un autre port : refusé", async () => {
	assert.match(String((await connect("required", KEY, "required", KEY, { port: PORT + 1 })).result), /n'a pas prouvé/);
});

test("service sans réponse (ancienne version) : accepté en warn, refusé en required", async () => {
	const silent = { on: () => undefined, off: () => undefined, emit: () => undefined };
	const options = { port: PORT, clientId: "organ", timeoutMs: 20, loadKey: () => KEY, warn: () => undefined };
	assert.equal(await authenticateToService(silent, { ...options, mode: "warn" }), false);
	await assert.rejects(authenticateToService(silent, { ...options, mode: "required" }), /version trop ancienne/);
});

test("preuve rejouée, réfléchie, sans défi ou mal formée : refusée", () => {
	const server = new ServiceAuthenticator("required", PORT, () => KEY);
	const last: any = {};
	const send = (event: string, data: any) => (last[event] = data);
	const socket = {};
	const clientNonce = newNonce();
	server.proof(socket, { proof: proofOf(KEY, "client", PORT, clientNonce, "") }, send);
	assert.equal(last[AUTH_RESULT_EVENT].authenticated, false, "sans défi");

	server.hello(socket, { clientNonce }, send);
	const first = last[AUTH_CHALLENGE_EVENT];
	server.proof(socket, { proof: first.proof }, send);
	assert.equal(last[AUTH_RESULT_EVENT].authenticated, false, "preuve du service renvoyée");
	const good = proofOf(KEY, "client", PORT, clientNonce, first.serverNonce);
	server.proof(socket, { proof: good }, send);
	assert.equal(last[AUTH_RESULT_EVENT].authenticated, false, "une seule tentative par défi");
	server.hello(socket, { clientNonce }, send);
	server.proof(socket, { proof: good }, send);
	assert.equal(last[AUTH_RESULT_EVENT].authenticated, false, "ancienne preuve");

	for (const bad of [null, undefined, 3, "x", { clientNonce: 1 }, { proof: {}, clientId: {} }]) {
		server.hello(socket, bad, send);
		server.proof(socket, bad, send);
	}
	assert.equal(server.allows(socket), false);
	server.forget(socket);
	assert.deepEqual(server.status().unauthenticated, []);
});

test("mode : warn par défaut ; une faute de frappe ne désactive pas le contrôle", () => {
	assert.equal(authModeOf(""), "warn");
	assert.equal(authModeOf(" Required "), "required");
	assert.throws(() => authModeOf("requird"), /inconnu/);
});

test("fichier de clé : créé une fois, réservé au compte, commun aux programmes suivants", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "bacnet-key-"));
	try {
		const key = loadServiceKey({}, home);
		assert.match(key, /^[0-9a-f]{64}$/);
		assert.equal(loadServiceKey({}, home), key);
		const file = defaultKeyFile(home);
		if (process.platform !== "win32") {
			assert.equal(fs.statSync(file).mode & 0o777, 0o600);
			assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
		}
		assert.deepEqual(fs.readdirSync(path.dirname(file)), ["bacnet-service.key"], "pas de fichier temporaire laissé");
		assert.equal(loadServiceKey({ BACNET_SERVICE_KEY_FILE: file }, "/inexistant"), key);
		assert.equal(loadServiceKey({ BACNET_SERVICE_KEY: OTHER, BACNET_SERVICE_KEY_FILE: file }), OTHER);
		assert.throws(() => loadServiceKey({ BACNET_SERVICE_KEY_FILE: path.join(home, "absent") }), /introuvable/);
		assert.throws(() => loadServiceKey({ BACNET_SERVICE_KEY: "court" }), /trop courte/);
	} finally {
		fs.rmSync(home, { recursive: true });
	}
});
