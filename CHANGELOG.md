# Changelog

## 1.5.1

### Confirmations d'écriture en retard
- La confirmation d'une écriture ne dit pas quel objet elle concerne : arrivée après son délai, elle pouvait valider une écriture plus récente ayant repris son numéro, et la commande était annoncée réussie à tort. Le numéro d'une demande restée sans réponse n'est plus repris pour le même automate pendant 60 s (`retiredInvokeIdTime`). Si les 256 numéros sont mis de côté, le plus ancien est repris.

### Points tout ou rien en erreur
- Quand l'automate répond par une erreur sur un point tout ou rien, la valeur est vide, comme pour les autres types. Avant, elle valait « 1 » : alarme active à tort, par exemple.

## 1.5.0

### Accès au service : clé partagée (capacité `auth`)
- Avant, tout programme de la machine pouvait se connecter au service et écrire sur les automates. L'organ et le service prouvent maintenant qu'ils ont la même clé, sans l'envoyer (défi / réponse HMAC-SHA256, dans les deux sens : l'organ vérifie aussi le service).
- Clé créée au premier démarrage dans `~/.spinalcom/bacnet-service.key`, lisible par le seul compte qui l'a créée. Comptes différents : fichier commun `BACNET_SERVICE_KEY_FILE`, ou `BACNET_SERVICE_KEY` en dernier recours.
- `BACNET_SERVICE_AUTH` : `warn` (par défaut ; les programmes sans la clé sont acceptés et signalés dans le log), `required` (refusés), `off`. Passer à `required` une fois le service et tous les organs à jour, avec le même réglage partout.
- Santé : `auth.mode` et `auth.unauthenticated` (programmes connectés sans la clé).
- Un message mal formé n'arrête plus le service.
- Hors de portée : un programme lancé avec le même compte (il peut lire la clé), et les automates eux-mêmes, que BACnet/IP n'authentifie pas (réseau dédié ou pare-feu).

### Réponses tardives
- Une réponse arrivée après son délai pouvait être prise pour celle d'une demande plus récente ayant repris son numéro (256 numéros seulement) : variable enregistrée avec le nom de l'automate, valeur ou description fausse. Le client BACnet vérifie maintenant l'objet, la propriété et l'index de chaque réponse de lecture (ReadProperty, ReadPropertyMultiple) ; une réponse étrangère est ignorée et la bonne reste attendue.

### Noms perdus
- `_getObjectDetail` relit les objets absents de la réponse ou revenus sans nom, au lieu de les laisser se perdre. Abandon après 3 délais dépassés d'affilée.

## 1.4.0

### Liste d'objets lue par lots
- Automates qui ne savent pas envoyer leur liste d'objets en une fois : les éléments sont demandés par 25 dans une même requête (ReadPropertyMultiple avec index), puis par 8, puis un par un si l'automate refuse. Un élément manquant est relu seul.
- Un automate qui répond « réponse trop longue » (Abort 1) passe aussi à cette lecture ; avant, la récupération échouait.

### Valeurs avec l'état des points (capacité `pointValues`)
- `getPointStatus(device, objects, { values: true })` lit aussi Present_Value, dans la même requête.

### Santé
- `reducedPackets` : automates lus en paquets de 1024 octets parce que le réseau perd leurs grandes réponses.

### Grandes réponses perdues (VPN, tunnel)
- Un réseau qui perd les paquets de ~1500 octets faisait échouer la lecture groupée de la liste d'objets et du détail des points : 3 s d'attente par paquet, puis lecture élément par élément (plusieurs minutes par automate). Une lecture à grande réponse restée sans réponse est maintenant retentée une fois en 1024 octets ; si elle passe, la limite est retenue 24 h pour cet automate et signalée dans le log.
- Les petites lectures (polling, disponibilité) ne sont pas retentées. Un automate qui ne répond pas non plus en 1024 octets n'est pas retenté avant 5 min.

### Dépendances et tests automatiques
- `brace-expansion` mis à jour : plus de vulnérabilité connue hors développement.
- GitHub Actions : compilation et tests à chaque push et pull request.

### État réel des points et libellés (capacité `pointStatus`)
- `getPointStatus(device, objects, { texts })` : lit Status_Flags (en alarme, en défaut, forcé localement, hors service) et Reliability, et sur demande les libellés des états (State_Text, Active_Text, Inactive_Text). En ReadPropertyMultiple si l'automate le permet, sinon propriété par propriété. Une propriété absente ou un objet inconnu ne fait pas échouer les autres.

### Arrêt propre
- `stopBacnetService(timeoutMs)` annule les abonnements COV auprès des automates puis libère le port. Appelé par `index.js` sur SIGINT / SIGTERM (pm2, Ctrl+C), et par l'organ qui héberge le service. Avant, les automates continuaient de notifier un programme arrêté jusqu'à l'expiration des abonnements (5 min).

### Écriture refusée : vraie raison remontée
- Quand plusieurs types de valeur sont essayés, le refus de l'automate (lecture seule, hors plage…) n'est plus masqué par le « type invalide » du dernier essai.

### Capacité `releasePriority`
- La poignée de main annonce `releasePriority` : ce service écrit NULL (et non 0) quand une demande d'écriture porte `release: true`. L'organ ne relâche une priorité que si le service l'annonce.

### COV partagé entre plusieurs organs
- Un seul service BACnet par machine peut servir plusieurs organs (configuration dans le README de l'organ, « Several organs on the same machine »).
- Un organ qui se désabonne d'un point ne coupe plus l'abonnement des autres : l'annulation n'est envoyée à l'automate (et le renouvellement arrêté) qu'avec le dernier organ abonné.
- Un organ qui se réabonne au même point n'est plus enregistré plusieurs fois (notifications en double).
- Un organ déconnecté est retiré de tous ses points ; ceux qu'il était seul à suivre sont annulés auprès des automates.

### Avertissement : port BACnet partagé avec un autre programme
- Au démarrage puis toutes les 60 s, le service vérifie (Linux, via `/proc`) qu'aucun autre programme de la machine n'a ouvert son port BACnet (`BACNET_PORT`, 47808 par défaut). Sinon il écrit `[ATTENTION] Le port BACnet 47808 (UDP) est aussi ouvert par : pid … « commande »`, une fois par nouveau conflit, puis un message quand le port n'est plus partagé.
- Pourquoi : beaucoup d'automates répondent toujours sur 47808. Avec deux programmes sur ce port, le système ne remet chaque réponse qu'à l'un d'eux ; l'autre voit ses lectures échouer en ERR_TIMEOUT sans autre indice (cas d'un connecteur de démonstration lancé par PM2 à côté de l'organ).
- `BACNET_PORT_CHECK_MS` : intervalle de vérification en ms (0 = seulement au démarrage). Hors Linux, rien n'est vérifié.

### Relâche d'une commande
- Une demande d'écriture avec `release: true` relâche la priorité (NULL). Le graphe supprime les valeurs `null` : l'organ ne pouvait pas transmettre une relâche.
- Correction : `null` sur un point tout ou rien était converti en 0 et écrivait « Arrêt » au lieu de relâcher.

### Découverte broadcast sur toutes les interfaces
- Sans IP définie (ni interface, ni adresse de broadcast autre que 255.255.255.255, dans la demande ou dans `BACNET_INTERFACE`), le Who-Is part aussi vers l'adresse de broadcast de chaque interface IPv4 active. Avant, 255.255.255.255 ne sortait que par l'interface de la route par défaut : les automates d'une seconde carte réseau n'étaient pas trouvés.
- Ignorés : la boucle locale et les liens sans broadcast (/31, /32, typiquement les VPN). Une interface en échec n'arrête pas les autres. Avec une interface ou une adresse de broadcast précise, rien ne change.
- `lib/bacstack` : option `broadcast` de `whoIs`, pour envoyer une vraie trame broadcast vers l'adresse d'un sous-réseau.
- Tests : `broadcast-targets.test.ts`.

### Plus de délai dépassé sur une requête encore en cours
- Requête en file d'attente : le service envoie maintenant un signal de vie toutes les `BACNET_SERVICE_HEARTBEAT_MS` (10 s) avec sa position. Avant, rien n'était envoyé entre la mise en file et le démarrage : l'organ, sans nouvelles depuis 60 s, abandonnait une requête qui attendait simplement son tour (lectures lourdes en série sur un même automate ou un même routeur MS/TP).
- Échéance glissante : chaque étape de progression (liste d'objets, détail des objets, découverte…) repousse l'échéance de `timeoutMs`. Seule une requête qui n'avance plus expire. Plafond : `BACNET_SERVICE_MAX_RUN_MS` (2 h par défaut). Avant, une longue récupération des points était coupée à l'échéance fixe (15 min) alors qu'elle avançait encore.
- Lectures lourdes en file : leur attente a sa propre limite, `BACNET_SERVICE_BULK_QUEUE_TIMEOUT_MS` (1 h par défaut). Elles sont sérialisées par automate ou par routeur et limitées à 4 en tout : avec la création des points au démarrage et une lecture des objets lancée depuis le Studio, une requête pouvait attendre plus de 5 min et était rejetée alors que rien n'était bloqué. Les autres requêtes gardent `BACNET_SERVICE_QUEUE_TIMEOUT_MS` (5 min).
- Automate perdu en cours de lecture : après un paquet ou un objet illisible (et après 3 éléments d'Object_List illisibles de suite), le service revérifie que l'automate répond. S'il ne répond plus, la lecture s'arrête avec « Device is not available » au lieu d'enchaîner les délais réseau. Un pas en échec signale la progression sans repousser l'échéance : sans cette règle, l'échéance glissante laissait une lecture sur un automate perdu tourner jusqu'au plafond de 2 h.
- Correction : un paquet de 10 objets entièrement illisible (après la relecture objet par objet) faisait échouer tout le détail des objets. Il est maintenant sauté et les autres objets sont rendus.
- Tests : signal de vie en file, échéance glissante et plafond, pas en échec, limite d'attente des lectures lourdes, paquet illisible, automate perdu en cours de lecture. 33 tests sur 33.

### Lectures lourdes derrière un routeur MS/TP
- Le verrou « une lecture lourde à la fois » porte sur le routeur (adresse IP) pour les automates MS/TP (SADR renseigné), et non plus sur chaque automate : un bus MS/TP ne supporte pas plusieurs inventaires en parallèle.

### Correction : lecture des objets qui tournait à l'infini
- `getItemListByFragment` lit d'abord la longueur d'Object_List (index 0), puis exactement les éléments 1..N, avec une nouvelle tentative par élément. Avant, la boucle `while (!finish)` ne s'arrêtait que sur une erreur de l'automate. Un automate qui répond à un index hors limites par une liste vide ou en répétant le dernier élément la faisait tourner sans fin : sur le simulateur, plus de 209 000 lectures en 5 s pour 11 objets.
- Si la longueur est illisible, repli sur l'ancienne méthode, mais bornée : arrêt sur erreur, réponse vide, élément répété ou `BACNET_MAX_OBJECT_LIST_ITEMS` (20 000). Les doublons sont retirés.
- `_getDeviceObjectList` ignore les éléments mal formés au lieu de planter.

### Communication avec l'organ (protocole IPC 2, rétrocompatible)
- **Ordonnanceur** (`requestScheduler.ts`). Files par priorité : écriture, puis lectures courtes, puis lectures lourdes et découvertes. La concurrence est bornée (`BACNET_SERVICE_MAX_CONCURRENT`, 24). Un automate n'a qu'une lecture lourde à la fois, et le service au plus `BACNET_SERVICE_MAX_BULK` (4) au total. Les lectures de supervision ne sont pas bloquées pendant une lecture d'inventaire.
- **Échéance par requête** : `timeoutMs` est envoyé par l'organ, avec des valeurs par défaut par file. L'attente en file est limitée (`BACNET_SERVICE_QUEUE_TIMEOUT_MS`, 5 min). Une requête expirée s'arrête au prochain point de contrôle, et une réponse d'erreur est envoyée même si la fonction ne rend jamais la main.
- **Annulation** : message `bacnet_cancel` de l'organ. Les requêtes d'un organ sont annulées à sa déconnexion.
- **Progression et battement de cœur** : message `bacnet_progress_<id>`, avec les étapes `objectList`, `objectDetail` et `discoveryProbe`, plus un battement toutes les 10 s (`BACNET_SERVICE_HEARTBEAT_MS`).
- **Mutualisation** : une lecture identique déjà en cours est partagée au lieu d'être relancée.
- **Poignée de main** : `__hello` renvoie le protocole, la version et les capacités. `__health` renvoie l'état des files.
- Seules les méthodes publiques et les `_getXxx` historiques sont appelables à distance.
- Un organ ancien (sans `timeoutMs`) fonctionne toujours, avec les échéances par défaut.

### Découverte
- Les cibles unicast muettes sont sondées par lots de 8 (`BACNET_DISCOVERY_PROBE_CONCURRENCY`), au lieu d'une à une (environ 6 s par adresse, plus de 7 min pour 70 adresses). La progression est remontée et la découverte s'arrête si elle est annulée.
- Une erreur pendant la sonde rejette la découverte. Avant, la promesse restait sans réponse.

### Tests
- Nouveau `src/tests/object-list-and-scheduler.test.ts` (11 tests). Le simulateur reçoit l'option `objectListQuirks` (`noCount`, `repeatLast`, `emptyAfterEnd`). 26 tests sur 26.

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
