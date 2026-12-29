"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/* Avertissement : un autre programme écoute sur le port BACnet (les réponses des automates peuvent lui arriver). */
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const node_child_process_1 = require("node:child_process");
const portConflict_1 = require("../utils/portConflict");
const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops\n";
const line = (sl, local, inode) => `${String(sl).padStart(4)}: ${local} 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 2 0000000000000000 0\n`;
(0, node_test_1.test)("sockets UDP d'un port lus dans /proc/net/udp (IPv4 et IPv6), les autres ports ignorés", () => {
    const v4 = HEADER + line(0, "00000000:BAC0", 111) + line(1, "0100007F:BAC1", 222) + line(2, "08F8FEA9:BAC0", 333);
    const v6 = HEADER + line(0, "00000000000000000000000000000000:BAC0", 444);
    strict_1.default.deepEqual((0, portConflict_1.parseProcNetUdp)(v4, 47808), ["111", "333"]);
    strict_1.default.deepEqual((0, portConflict_1.parseProcNetUdp)(v6, 47808), ["444"]);
    strict_1.default.deepEqual((0, portConflict_1.parseProcNetUdp)("", 47808), []);
});
/** faux /proc : net/udp + processus avec leurs sockets et leur ligne de commande */
function fakeProc(udp, processes) {
    const root = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "fake-proc-"));
    (0, node_fs_1.mkdirSync)((0, node_path_1.join)(root, "net"));
    (0, node_fs_1.writeFileSync)((0, node_path_1.join)(root, "net", "udp"), udp);
    for (const [pid, p] of Object.entries(processes)) {
        (0, node_fs_1.mkdirSync)((0, node_path_1.join)(root, pid, "fd"), { recursive: true });
        (0, node_fs_1.writeFileSync)((0, node_path_1.join)(root, pid, "cmdline"), p.cmd.split(" ").join("\0") + "\0");
        p.inodes.forEach((inode, i) => (0, node_fs_1.symlinkSync)(`socket:[${inode}]`, (0, node_path_1.join)(root, pid, "fd", String(i + 3))));
    }
    return root;
}
(0, node_test_1.test)("autres programmes sur le port : le service lui-même est écarté, le propriétaire inconnu est signalé quand même", () => __awaiter(void 0, void 0, void 0, function* () {
    const udp = HEADER + line(0, "00000000:BAC0", 100) + line(1, "00000000:BAC0", 200) + line(2, "00000000:BAC0", 300) + line(3, "00000000:BAC1", 400);
    const procRoot = fakeProc(udp, {
        10: { cmd: "node index.js", inodes: [100] }, // le service
        20: { cmd: "node /opt/demo-bacnet-reel/dist/index.js", inodes: [200, 400] },
    });
    const conflicts = yield (0, portConflict_1.findPortConflicts)(47808, { procRoot, selfPid: 10 });
    strict_1.default.deepEqual(conflicts, [
        { inode: "200", pid: 20, command: "node /opt/demo-bacnet-reel/dist/index.js" },
        { inode: "300" }, // socket d'un autre utilisateur : propriétaire illisible
    ]);
    strict_1.default.deepEqual(yield (0, portConflict_1.findPortConflicts)(47808, { procRoot: "/nexistepas", selfPid: 10 }), [], "sans /proc : aucun avertissement");
    const message = (0, portConflict_1.portConflictMessage)(47808, conflicts);
    strict_1.default.match(message, /47808/);
    strict_1.default.match(message, /pid 20 « node \/opt\/demo-bacnet-reel\/dist\/index\.js »/);
    strict_1.default.match(message, /un programme d'un autre utilisateur/);
}));
(0, node_test_1.test)("surveillance : un avertissement par nouveau conflit, rien de répété, message quand il disparaît", () => __awaiter(void 0, void 0, void 0, function* () {
    let udp = HEADER + line(0, "00000000:BAC0", 100);
    const procRoot = fakeProc(udp, { 10: { cmd: "node index.js", inodes: [100] }, 20: { cmd: "node demo.js", inodes: [200] } });
    const logs = [];
    const watch = (0, portConflict_1.createPortConflictWatch)(47808, { procRoot, selfPid: 10, log: (m) => logs.push(m) });
    yield watch.check();
    strict_1.default.equal(logs.length, 0, "seul le service : rien");
    (0, node_fs_1.writeFileSync)((0, node_path_1.join)(procRoot, "net", "udp"), (udp += line(1, "00000000:BAC0", 200)));
    yield watch.check();
    yield watch.check();
    strict_1.default.equal(logs.length, 1, "un seul avertissement tant que le conflit dure");
    strict_1.default.match(logs[0], /pid 20 « node demo\.js »/);
    (0, node_fs_1.writeFileSync)((0, node_path_1.join)(procRoot, "net", "udp"), HEADER + line(0, "00000000:BAC0", 100));
    yield watch.check();
    strict_1.default.equal(logs.length, 2);
    strict_1.default.match(logs[1], /plus partagé/);
}));
(0, node_test_1.test)("vrai système (Linux) : un autre processus qui ouvre le port est trouvé", { skip: process.platform !== "linux" }, () => __awaiter(void 0, void 0, void 0, function* () {
    const port = 46000 + Math.floor(Math.random() * 900); // hors des ports des autres tests (478xx)
    const child = (0, node_child_process_1.spawn)(process.execPath, ["-e", `const s=require("dgram").createSocket({type:"udp4",reuseAddr:true});s.bind(${port},()=>console.log("prêt"));setTimeout(()=>{},30000)`]);
    try {
        yield new Promise((resolve, reject) => {
            child.stdout.once("data", () => resolve());
            child.once("error", reject);
        });
        const conflicts = yield (0, portConflict_1.findPortConflicts)(port);
        strict_1.default.equal(conflicts.length, 1);
        strict_1.default.equal(conflicts[0].pid, child.pid);
        strict_1.default.match(conflicts[0].command || "", /node|-e/);
    }
    finally {
        child.kill();
    }
}));
//# sourceMappingURL=port-conflict.test.js.map