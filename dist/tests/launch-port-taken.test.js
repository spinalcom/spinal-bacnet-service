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
/*
 * Lancement du service quand son port IPC est déjà pris (course entre deux organs en mode « auto »,
 * ou `lsof` absent / programme d'un autre utilisateur) : le lancement doit échouer, pas rester bloqué.
 */
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const node_net_1 = __importDefault(require("node:net"));
process.env.BACNET_SERVICE_KEY = "cle-de-test-du-service-bacnet-0123456789"; // ne pas créer de clé dans le compte qui lance les tests
const functions_1 = require("../utils/functions");
(0, node_test_1.test)("port IPC déjà pris et invisible pour la vérification préalable : échec du lancement, sans blocage", () => __awaiter(void 0, void 0, void 0, function* () {
    const port = 46950 + Math.floor(Math.random() * 40);
    const blocker = node_net_1.default.createServer();
    yield new Promise((resolve) => blocker.listen(port, "127.0.0.1", resolve));
    const path = process.env.PATH;
    process.env.PATH = ""; // lsof introuvable : la vérification préalable ne voit rien
    try {
        const outcome = yield Promise.race([
            (0, functions_1.launchBacnetService)(port, "test-port-pris").then(() => "lancé", (error) => `échec ${error.code || error.message}`),
            new Promise((resolve) => setTimeout(() => resolve("bloqué"), 3000)),
        ]);
        strict_1.default.equal(outcome, "échec EADDRINUSE");
    }
    finally {
        process.env.PATH = path;
        blocker.close();
    }
}));
//# sourceMappingURL=launch-port-taken.test.js.map