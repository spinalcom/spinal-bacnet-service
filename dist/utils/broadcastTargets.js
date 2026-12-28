"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.LIMITED_BROADCAST = void 0;
exports.listBroadcastTargets = listBroadcastTargets;
exports.usesAllInterfaces = usesAllInterfaces;
const os = __importStar(require("node:os"));
/** broadcast limité : le système ne l'envoie que sur UNE interface (celle de la route par défaut) */
exports.LIMITED_BROADCAST = "255.255.255.255";
/**
 * Adresse de broadcast de chaque interface IPv4 active de la machine (ex. 192.168.8.225/22 -> 192.168.11.255).
 * Ignorées : la boucle locale et les liens sans broadcast (/31 et /32, typiquement les VPN).
 */
function listBroadcastTargets(interfaces = os.networkInterfaces()) {
    const targets = new Map();
    for (const [name, infos] of Object.entries(interfaces)) {
        for (const info of infos || []) {
            if (info.internal || info.family !== "IPv4")
                continue;
            const mask = info.netmask.split(".").map(Number);
            if (mask[3] >= 254)
                continue; // /31 ou /32
            const broadcast = info.address
                .split(".")
                .map((byte, i) => (Number(byte) | (~mask[i] & 255)))
                .join(".");
            if (!targets.has(broadcast))
                targets.set(broadcast, { name, address: info.address, broadcast });
        }
    }
    return Array.from(targets.values());
}
/** aucune IP définie (ni interface, ni adresse de broadcast précise) : la découverte utilise toutes les interfaces */
function usesAllInterfaces(options) {
    var _a, _b;
    const iface = (_a = options.interface) === null || _a === void 0 ? void 0 : _a.trim();
    const broadcast = (_b = options.broadcastAddress) === null || _b === void 0 ? void 0 : _b.trim();
    return (!iface || iface === "0.0.0.0") && (!broadcast || broadcast === exports.LIMITED_BROADCAST);
}
//# sourceMappingURL=broadcastTargets.js.map