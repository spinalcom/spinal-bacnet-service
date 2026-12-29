/* Avertissement : un autre programme écoute sur le port BACnet (les réponses des automates peuvent lui arriver). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { parseProcNetUdp, findPortConflicts, portConflictMessage, createPortConflictWatch } from "../utils/portConflict";

const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n";
const line = (sl: number, local: string, inode: number) =>
	`${String(sl).padStart(4)}: ${local} 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 2 0000000000000000 0\n`;

test("sockets UDP d'un port lus dans /proc/net/udp (IPv4 et IPv6), les autres ports ignorés", () => {
	const v4 = HEADER + line(0, "00000000:BAC0", 111) + line(1, "0100007F:BAC1", 222) + line(2, "08F8FEA9:BAC0", 333);
	const v6 = HEADER + line(0, "00000000000000000000000000000000:BAC0", 444);
	assert.deepEqual(parseProcNetUdp(v4, 47808), ["111", "333"]);
	assert.deepEqual(parseProcNetUdp(v6, 47808), ["444"]);
	assert.deepEqual(parseProcNetUdp("", 47808), []);
});

/** faux /proc : net/udp + processus avec leurs sockets et leur ligne de commande */
function fakeProc(udp: string, processes: Record<number, { cmd: string; inodes: number[] }>) {
	const root = mkdtempSync(join(tmpdir(), "fake-proc-"));
	mkdirSync(join(root, "net"));
	writeFileSync(join(root, "net", "udp"), udp);
	for (const [pid, p] of Object.entries(processes)) {
		mkdirSync(join(root, pid, "fd"), { recursive: true });
		writeFileSync(join(root, pid, "cmdline"), p.cmd.split(" ").join("\0") + "\0");
		p.inodes.forEach((inode, i) => symlinkSync(`socket:[${inode}]`, join(root, pid, "fd", String(i + 3))));
	}
	return root;
}

test("autres programmes sur le port : le service lui-même est écarté, le propriétaire inconnu est signalé quand même", async () => {
	const udp = HEADER + line(0, "00000000:BAC0", 100) + line(1, "00000000:BAC0", 200) + line(2, "00000000:BAC0", 300) + line(3, "00000000:BAC1", 400);
	const procRoot = fakeProc(udp, {
		10: { cmd: "node index.js", inodes: [100] }, // le service
		20: { cmd: "node /opt/demo-bacnet-reel/dist/index.js", inodes: [200, 400] },
	});
	const conflicts = await findPortConflicts(47808, { procRoot, selfPid: 10 });
	assert.deepEqual(conflicts, [
		{ inode: "200", pid: 20, command: "node /opt/demo-bacnet-reel/dist/index.js" },
		{ inode: "300" }, // socket d'un autre utilisateur : propriétaire illisible
	]);
	assert.deepEqual(await findPortConflicts(47808, { procRoot: "/nexistepas", selfPid: 10 }), [], "sans /proc : aucun avertissement");

	const message = portConflictMessage(47808, conflicts);
	assert.match(message, /47808/);
	assert.match(message, /pid 20 « node \/opt\/demo-bacnet-reel\/dist\/index\.js »/);
	assert.match(message, /un programme d'un autre utilisateur/);
});

test("surveillance : un avertissement par nouveau conflit, rien de répété, message quand il disparaît", async () => {
	let udp = HEADER + line(0, "00000000:BAC0", 100);
	const procRoot = fakeProc(udp, { 10: { cmd: "node index.js", inodes: [100] }, 20: { cmd: "node demo.js", inodes: [200] } });
	const logs: string[] = [];
	const watch = createPortConflictWatch(47808, { procRoot, selfPid: 10, log: (m) => logs.push(m) });

	await watch.check();
	assert.equal(logs.length, 0, "seul le service : rien");
	writeFileSync(join(procRoot, "net", "udp"), (udp += line(1, "00000000:BAC0", 200)));
	await watch.check();
	await watch.check();
	assert.equal(logs.length, 1, "un seul avertissement tant que le conflit dure");
	assert.match(logs[0], /pid 20 « node demo\.js »/);
	writeFileSync(join(procRoot, "net", "udp"), HEADER + line(0, "00000000:BAC0", 100));
	await watch.check();
	assert.equal(logs.length, 2);
	assert.match(logs[1], /plus partagé/);
});

test("vrai système (Linux) : un autre processus qui ouvre le port est trouvé", { skip: process.platform !== "linux" }, async () => {
	const port = 46000 + Math.floor(Math.random() * 900); // hors des ports des autres tests (478xx)
	const child = spawn(process.execPath, ["-e", `const s=require("dgram").createSocket({type:"udp4",reuseAddr:true});s.bind(${port},()=>console.log("prêt"));setTimeout(()=>{},30000)`]);
	try {
		await new Promise<void>((resolve, reject) => {
			child.stdout.once("data", () => resolve());
			child.once("error", reject);
		});
		const conflicts = await findPortConflicts(port);
		assert.equal(conflicts.length, 1);
		assert.equal(conflicts[0].pid, child.pid);
		assert.match(conflicts[0].command || "", /node|-e/);
	} finally {
		child.kill();
	}
});
