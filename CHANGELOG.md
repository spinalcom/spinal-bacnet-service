# Changelog

## 1.3.0 — 2026-12-15

### Corrections
- **COV** : les notifications sont routées vers le client abonné avec la clé `ip_type_instance`. Avant, la clé était l'IP seule : aucun changement COV n'atteignait l'organ.
- **COV** : l'identifiant de processus abonné est un entier unique. Avant, une chaîne était passée et encodée `0`.
- **COV** : les abonnements ont une durée de vie finie (`BACNET_COV_LIFETIME`, 300 s par défaut) et sont renouvelés à 80 %. Avant, la durée était illimitée, sans renouvellement.
- **COV** : les notifications confirmées sont acquittées et transmises.
- **COV** : fuite mémoire corrigée (un socket était ajouté à un tableau à chaque message).
- **Écriture** : une consigne analogique est écrite en REAL d'abord. Avant, l'UNSIGNED était essayé en premier et 21.5 s'encodait 21. Les multi-états sont écrits en UNSIGNED.
- **Découverte** : arrêt anticipé après 2 s sans nouvel I-Am (`BACNET_DISCOVERY_QUIET_MS`), au lieu de 15 s systématiques.
- **Découverte** : la sonde ReadProperty fonctionne sans deviceId (instance joker 4194303) et tourne pour chaque cible restée muette.
- **Lecture** : le choix ReadPropertyMultiple / ReadProperty repose sur `Protocol_Services_Supported`, et non plus sur la segmentation. Le résultat est mis en cache.
- **Lecture** : plus de ReadProperty de disponibilité avant chaque paquet de 10 objets ni avant chaque objet. Mesuré sur un automate RPM sans segmentation : 92 → 3 requêtes pour l'inventaire, 33 → 3 pour 3 cycles de polling.
- `isValidValue` renvoie un booléen strict (le test existant échouait).

### Tests
- Nouveau `src/tests/simulator-integration.test.ts` : automates BACnet simulés en UDP local (Linux). 15 tests sur 15.
