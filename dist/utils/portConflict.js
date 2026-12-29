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
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseProcNetUdp = parseProcNetUdp;
exports.findPortConflicts = findPortConflicts;
exports.portConflictMessage = portConflictMessage;
exports.createPortConflictWatch = createPortConflictWatch;
exports.startPortConflictWatch = startPortConflictWatch;
/*
 * Port BACnet partagé avec un autre programme de la machine.
 *
 * Beaucoup d'automates répondent toujours sur le port 47808, quel que soit le port qui les interroge.
 * Si deux programmes l'ouvrent (option reuseAddr), le système ne remet chaque réponse qu'à l'un des deux :
 * l'autre attend en vain et ses lectures finissent en ERR_TIMEOUT, sans autre indice.
 * Ce module repère ces autres programmes (Linux, via /proc) pour l'écrire dans le journal du service.
 */
const fs_1 = require("fs");
const path_1 = require("path");
/** inodes des sockets UDP liés au port, d'après le contenu de /proc/net/udp ou /proc/net/udp6 */
function parseProcNetUdp(text, port) {
    const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
    const inodes = [];
    for (const raw of text.split("\n").slice(1)) {
        const fields = raw.trim().split(/\s+/);
        if (fields.length < 10)
            continue;
        const local = fields[1];
        if (local.slice(local.lastIndexOf(":") + 1).toUpperCase() === hexPort && fields[9] !== "0")
            inodes.push(fields[9]);
    }
    return inodes;
}
function readText(path) {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            return yield fs_1.promises.readFile(path, "utf8");
        }
        catch (e) {
            return "";
        }
    });
}
/** processus propriétaire de chaque inode recherché (seuls les processus lisibles sont parcourus) */
function socketOwners(procRoot, wanted) {
    return __awaiter(this, void 0, void 0, function* () {
        const owners = new Map();
        let entries = [];
        try {
            entries = yield fs_1.promises.readdir(procRoot);
        }
        catch (e) {
            return owners;
        }
        for (const entry of entries) {
            if (!/^\d+$/.test(entry) || owners.size === wanted.size)
                continue;
            let fds = [];
            try {
                fds = yield fs_1.promises.readdir((0, path_1.join)(procRoot, entry, "fd"));
            }
            catch (e) {
                continue; // processus d'un autre utilisateur, ou terminé
            }
            for (const fd of fds) {
                let target = "";
                try {
                    target = yield fs_1.promises.readlink((0, path_1.join)(procRoot, entry, "fd", fd));
                }
                catch (e) {
                    continue;
                }
                const m = /^socket:\[(\d+)\]$/.exec(target);
                if (!m || !wanted.has(m[1]) || owners.has(m[1]))
                    continue;
                const command = (yield readText((0, path_1.join)(procRoot, entry, "cmdline"))).split("\0").filter(Boolean).join(" ");
                owners.set(m[1], { pid: Number(entry), command });
            }
        }
        return owners;
    });
}
/**
 * Sockets UDP du port ouverts par d'autres processus que celui-ci.
 * Liste vide hors Linux, ou si /proc est illisible : l'avertissement n'est qu'une aide au diagnostic.
 */
function findPortConflicts(port_1) {
    return __awaiter(this, arguments, void 0, function* (port, options = {}) {
        var _a;
        const procRoot = options.procRoot || "/proc";
        const selfPid = (_a = options.selfPid) !== null && _a !== void 0 ? _a : process.pid;
        const inodes = Array.from(new Set([...parseProcNetUdp(yield readText((0, path_1.join)(procRoot, "net", "udp")), port), ...parseProcNetUdp(yield readText((0, path_1.join)(procRoot, "net", "udp6")), port)]));
        if (!inodes.length)
            return [];
        const owners = yield socketOwners(procRoot, new Set(inodes));
        const conflicts = [];
        for (const inode of inodes) {
            const owner = owners.get(inode);
            if (owner && owner.pid === selfPid)
                continue;
            conflicts.push(owner ? { inode, pid: owner.pid, command: owner.command } : { inode });
        }
        return conflicts;
    });
}
function portConflictMessage(port, conflicts) {
    const who = conflicts.map((c) => (c.pid ? `pid ${c.pid} « ${c.command || "?"} »` : "un programme d'un autre utilisateur")).join(", ");
    return (`[ATTENTION] Le port BACnet ${port} (UDP) est aussi ouvert par : ${who}. ` +
        `Les automates répondent sur ce port : leurs réponses peuvent arriver à l'autre programme, et les lectures de ce service échouer en ERR_TIMEOUT. ` +
        `Ne gardez qu'un programme BACnet par machine (arrêtez l'autre).`);
}
/**
 * Vérification répétée : un avertissement à chaque nouveau conflit (pas de répétition tant qu'il dure),
 * et un message quand le port n'est plus partagé.
 */
function createPortConflictWatch(port, options = {}) {
    const log = options.log || ((message) => console.warn(message));
    let known = new Set();
    return {
        check() {
            return __awaiter(this, void 0, void 0, function* () {
                const conflicts = yield findPortConflicts(port, options);
                const current = new Set(conflicts.map((c) => c.inode));
                if (conflicts.some((c) => !known.has(c.inode)))
                    log(portConflictMessage(port, conflicts));
                else if (!conflicts.length && known.size)
                    log(`[INFO] Le port BACnet ${port} (UDP) n'est plus partagé avec un autre programme.`);
                known = current;
                return conflicts;
            });
        },
    };
}
/**
 * Surveille le port BACnet du service : au démarrage puis toutes les `BACNET_PORT_CHECK_MS` ms (60 s par défaut, 0 = jamais).
 * Ne fait rien hors Linux.
 */
function startPortConflictWatch(port) {
    if (process.platform !== "linux")
        return;
    const raw = Number.parseInt(process.env.BACNET_PORT_CHECK_MS || "", 10);
    const intervalMs = Number.isInteger(raw) && raw >= 0 ? raw : 60 * 1000;
    const watch = createPortConflictWatch(port);
    const run = () => watch.check().catch(() => undefined);
    run();
    if (intervalMs > 0)
        setInterval(run, intervalMs).unref();
}
//# sourceMappingURL=portConflict.js.map