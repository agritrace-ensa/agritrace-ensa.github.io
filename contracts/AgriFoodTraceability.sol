// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title AgriFoodTraceability
 * @notice Traçabilité agroalimentaire de bout en bout sur Ethereum.
 *         Chaque lot (batch) possède un historique immuable d'événements
 *         enregistrés par les acteurs de la chaîne : agriculteur -> transformateur
 *         -> distributeur -> détaillant. Les inspecteurs peuvent contrôler et
 *         rappeler un lot. Les consommateurs lisent l'historique via un QR code.
 *
 * Choix de conception :
 *  - Contrôle d'accès par rôles (OpenZeppelin AccessControl).
 *  - Garde du lot (custody) : seul le détenteur actuel peut ajouter des
 *    événements ou transférer le lot.
 *  - Ordre de la chaîne imposé : un lot ne peut aller que "vers l'aval"
 *    (Farmer=1 -> Processor=2 -> Distributor=3 -> Retailer=4).
 *  - Données lourdes (certificats, rapports de labo, photos) stockées hors
 *    chaîne (IPFS ou serveur) : seul leur hash keccak256/SHA-256 est ancré
 *    on-chain dans `dataHash` pour prouver qu'elles n'ont pas été modifiées.
 *  - Transformation : un lot transformé peut référencer un lot parent
 *    (ex. lot de tomates -> lot de sauce tomate) via `parentBatchId`.
 *    Un même lot peut donner plusieurs produits (lait -> yaourt + fromage).
 *  - Enquête de contamination : chaque lot connaît ses lots enfants
 *    (`getChildren`, `getDescendants`) et la liste de ses détenteurs
 *    successifs (`getCustodians`). Le rappel en cascade ne parcourt que
 *    l'arbre du lot rappelé : son coût ne dépend pas du nombre total de lots.
 */
contract AgriFoodTraceability is AccessControl {
    // ------------------------------------------------------------------
    // Rôles
    // ------------------------------------------------------------------
    bytes32 public constant FARMER_ROLE      = keccak256("FARMER_ROLE");
    bytes32 public constant PROCESSOR_ROLE   = keccak256("PROCESSOR_ROLE");
    bytes32 public constant DISTRIBUTOR_ROLE = keccak256("DISTRIBUTOR_ROLE");
    bytes32 public constant RETAILER_ROLE    = keccak256("RETAILER_ROLE");
    bytes32 public constant INSPECTOR_ROLE   = keccak256("INSPECTOR_ROLE");

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------
    enum BatchStatus { Active, Recalled, Sold }

    enum EventType {
        Harvest,        // 0 récolte (création du lot)
        Processing,     // 1 transformation / conditionnement
        QualityCheck,   // 2 contrôle qualité interne
        Storage,        // 3 stockage (température, humidité…)
        Transfer,       // 4 changement de détenteur
        Shipment,       // 5 expédition / transport
        Reception,      // 6 réception
        OnSale,         // 7 mise en rayon
        Sold,           // 8 vendu au consommateur
        Inspection,     // 9 inspection officielle
        Recall          // 10 rappel sanitaire
    }

    struct Participant {
        string name;        // ex. "Coopérative Al Baraka"
        string location;    // ex. "Larache, Maroc"
        bool registered;
    }

    /// @notice Demande d'inscription envoyée par un acteur lui-même : son adresse
    ///         est prouvée par sa signature, l'admin n'a plus qu'à approuver.
    struct RegistrationRequest {
        bytes32 role;
        string name;
        string location;
        uint64 requestedAt;
        bool pending;
        string rejectionReason; // rempli si l'admin refuse
    }

    struct Batch {
        uint256 id;
        string productName;     // ex. "Tomates bio"
        string origin;          // ex. "Ferme X, Souss-Massa"
        uint256 quantity;       // quantité
        string unit;            // "kg", "caisses", "bouteilles"…
        address creator;        // agriculteur (ou transformateur pour lot dérivé)
        address currentHolder;  // détenteur actuel
        uint256 parentBatchId;  // 0 si lot d'origine
        uint64 createdAt;
        BatchStatus status;
    }

    struct TraceEvent {
        EventType eventType;
        address actor;
        uint64 timestamp;
        string location;
        string details;     // texte court ou JSON (ex. {"tempC":4,"humidity":80})
        bytes32 dataHash;   // hash d'un document hors chaîne (0x0 si aucun)
    }

    // ------------------------------------------------------------------
    // Stockage
    // ------------------------------------------------------------------
    uint256 public batchCount;
    mapping(uint256 => Batch) private _batches;
    mapping(uint256 => TraceEvent[]) private _history;
    mapping(address => Participant) public participants;
    mapping(address => RegistrationRequest) public registrationRequests;
    address[] private _requesters; // toutes les adresses ayant déjà fait une demande
    address[] private _participantList;             // tous les acteurs déjà inscrits, révoqués compris
    mapping(address => bool) private _everRegistered; // évite les doublons dans _participantList
    mapping(address => uint256[]) private _batchesByActor;
    mapping(uint256 => uint256[]) private _children;    // lots dérivés directs
    mapping(uint256 => address[]) private _custodians;  // détenteurs successifs

    // ------------------------------------------------------------------
    // Événements Solidity (indexables par la DApp)
    // ------------------------------------------------------------------
    event ParticipantRegistered(address indexed account, bytes32 indexed role, string name);
    event ParticipantUpdated(address indexed account, string name, string location);
    event ParticipantRevoked(address indexed account);
    event RegistrationRequested(address indexed account, bytes32 indexed role, string name);
    event RegistrationRejected(address indexed account, string reason);
    event BatchCreated(uint256 indexed batchId, address indexed creator, string productName, uint256 parentBatchId);
    event TraceEventRecorded(uint256 indexed batchId, EventType indexed eventType, address indexed actor, uint256 eventIndex);
    event CustodyTransferred(uint256 indexed batchId, address indexed from, address indexed to);
    event BatchRecalled(uint256 indexed batchId, address indexed inspector, string reason);

    // ------------------------------------------------------------------
    // Erreurs
    // ------------------------------------------------------------------
    error BatchNotFound(uint256 batchId);
    error NotCurrentHolder(uint256 batchId, address caller);
    error BatchNotActive(uint256 batchId);
    error InvalidRecipient(address to);
    error InvalidEventType(EventType eventType);
    error NotSupplyChainActor(address account);
    error NotRegistered(address account);
    error AlreadyRecalled(uint256 batchId);
    error AlreadyRegistered(address account);
    error NoPendingRequest(address account);

    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ------------------------------------------------------------------
    // Modificateurs
    // ------------------------------------------------------------------
    modifier batchExists(uint256 batchId) {
        if (batchId == 0 || batchId > batchCount) revert BatchNotFound(batchId);
        _;
    }

    modifier onlyHolder(uint256 batchId) {
        if (_batches[batchId].currentHolder != msg.sender) revert NotCurrentHolder(batchId, msg.sender);
        _;
    }

    modifier onlyActive(uint256 batchId) {
        if (_batches[batchId].status != BatchStatus.Active) revert BatchNotActive(batchId);
        _;
    }

    /// @dev Un acteur révoqué par l'admin ne peut plus rien écrire,
    ///      même sur un lot qu'il détient encore.
    modifier onlyRegistered() {
        if (!participants[msg.sender].registered) revert NotRegistered(msg.sender);
        _;
    }

    // ------------------------------------------------------------------
    // Administration
    // ------------------------------------------------------------------
    /// @notice L'administrateur (autorité / consortium) enregistre un acteur.
    ///         Un acteur n'a qu'un seul rôle : pour en changer, il faut le révoquer
    ///         puis le réinscrire (un acteur ne doit pas pouvoir inspecter ses propres lots).
    function registerParticipant(
        address account,
        bytes32 role,
        string calldata name,
        string calldata location
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _register(account, role, name, location);
    }

    // ------------------------------------------------------------------
    // Demandes d'inscription (l'acteur demande, l'admin décide)
    // ------------------------------------------------------------------
    /// @notice Un acteur connecté avec MetaMask demande un rôle. L'adresse est
    ///         celle qui signe : impossible de faire une demande pour quelqu'un d'autre.
    function requestRegistration(bytes32 role, string calldata name, string calldata location) external {
        if (participants[msg.sender].registered) revert AlreadyRegistered(msg.sender);
        _requireKnownRole(role);
        require(bytes(name).length > 0, "Name required");
        RegistrationRequest storage r = registrationRequests[msg.sender];
        if (r.requestedAt == 0) _requesters.push(msg.sender);
        r.role = role;
        r.name = name;
        r.location = location;
        r.requestedAt = uint64(block.timestamp);
        r.pending = true;
        r.rejectionReason = "";
        emit RegistrationRequested(msg.sender, role, name);
    }

    /// @notice L'admin accepte la demande : l'acteur reçoit le rôle demandé.
    function approveRegistration(address account) external onlyRole(DEFAULT_ADMIN_ROLE) {
        RegistrationRequest storage r = registrationRequests[account];
        if (!r.pending) revert NoPendingRequest(account);
        r.pending = false;
        _register(account, r.role, r.name, r.location);
    }

    /// @notice L'admin refuse la demande (l'acteur peut en refaire une).
    function rejectRegistration(address account, string calldata reason) external onlyRole(DEFAULT_ADMIN_ROLE) {
        RegistrationRequest storage r = registrationRequests[account];
        if (!r.pending) revert NoPendingRequest(account);
        r.pending = false;
        r.rejectionReason = reason;
        emit RegistrationRejected(account, reason);
    }

    /// @notice Demandes en attente, pour l'écran de l'admin.
    function getPendingRequests()
        external
        view
        returns (address[] memory accounts, RegistrationRequest[] memory requests)
    {
        uint256 n;
        for (uint256 i; i < _requesters.length; i++) if (registrationRequests[_requesters[i]].pending) n++;
        accounts = new address[](n);
        requests = new RegistrationRequest[](n);
        uint256 k;
        for (uint256 i; i < _requesters.length; i++) {
            address a = _requesters[i];
            if (registrationRequests[a].pending) {
                accounts[k] = a;
                requests[k++] = registrationRequests[a];
            }
        }
    }

    /// @notice Corrige le nom ou la localisation d'un acteur.
    function updateParticipant(address account, string calldata name, string calldata location)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (!participants[account].registered) revert NotRegistered(account);
        participants[account].name = name;
        participants[account].location = location;
        emit ParticipantUpdated(account, name, location);
    }

    /// @notice Retire tous ses rôles à un acteur (fraude, cessation d'activité…).
    ///         Son nom reste lisible dans l'historique déjà enregistré.
    function revokeParticipant(address account) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (!participants[account].registered) revert NotRegistered(account);
        participants[account].registered = false;
        _revokeRole(FARMER_ROLE, account);
        _revokeRole(PROCESSOR_ROLE, account);
        _revokeRole(DISTRIBUTOR_ROLE, account);
        _revokeRole(RETAILER_ROLE, account);
        _revokeRole(INSPECTOR_ROLE, account);
        emit ParticipantRevoked(account);
    }

    // ------------------------------------------------------------------
    // Cycle de vie d'un lot
    // ------------------------------------------------------------------
    /// @notice Un agriculteur crée un lot à la récolte.
    function createBatch(
        string calldata productName,
        string calldata origin,
        uint256 quantity,
        string calldata unit,
        string calldata details,
        bytes32 dataHash
    ) external onlyRole(FARMER_ROLE) returns (uint256) {
        uint256 id = _newBatch(productName, origin, quantity, unit, 0);
        _record(id, EventType.Harvest, origin, details, dataHash);
        return id;
    }

    /// @notice Un transformateur crée un lot dérivé d'un lot qu'il détient
    ///         (ex. lait -> fromage). Si `consumeParent` est vrai, le lot parent
    ///         passe au statut "Sold" (entièrement utilisé) ; sinon il reste
    ///         actif et peut servir à fabriquer d'autres produits.
    function createDerivedBatch(
        uint256 parentBatchId,
        string calldata productName,
        uint256 quantity,
        string calldata unit,
        string calldata location,
        string calldata details,
        bytes32 dataHash,
        bool consumeParent
    )
        external
        onlyRole(PROCESSOR_ROLE)
        batchExists(parentBatchId)
        onlyHolder(parentBatchId)
        onlyActive(parentBatchId)
        returns (uint256)
    {
        uint256 id = _newBatch(productName, _batches[parentBatchId].origin, quantity, unit, parentBatchId);
        _record(id, EventType.Processing, location, details, dataHash);

        if (consumeParent) _batches[parentBatchId].status = BatchStatus.Sold;
        _record(parentBatchId, EventType.Processing, location,
            string.concat(consumeParent ? "Entierement transforme en lot #" : "Utilise pour le lot #", _toString(id)),
            dataHash);
        return id;
    }

    /// @notice Le détenteur actuel ajoute un événement (stockage, contrôle, expédition…).
    function addTraceEvent(
        uint256 batchId,
        EventType eventType,
        string calldata location,
        string calldata details,
        bytes32 dataHash
    ) external onlyRegistered batchExists(batchId) onlyHolder(batchId) onlyActive(batchId) {
        if (
            eventType == EventType.Harvest || eventType == EventType.Transfer ||
            eventType == EventType.Inspection || eventType == EventType.Recall ||
            eventType == EventType.Sold
        ) revert InvalidEventType(eventType);

        if (eventType == EventType.OnSale && !hasRole(RETAILER_ROLE, msg.sender))
            revert InvalidEventType(eventType);

        _record(batchId, eventType, location, details, dataHash);
    }

    /// @notice Transfert de garde vers l'acteur suivant de la chaîne.
    function transferCustody(
        uint256 batchId,
        address to,
        string calldata location,
        string calldata details
    ) external onlyRegistered batchExists(batchId) onlyHolder(batchId) onlyActive(batchId) {
        uint8 fromRank = _rank(msg.sender);
        uint8 toRank = _rank(to);
        if (to == msg.sender || toRank == 0 || toRank < fromRank) revert InvalidRecipient(to);

        _batches[batchId].currentHolder = to;
        _batchesByActor[to].push(batchId);
        _custodians[batchId].push(to);
        _record(batchId, EventType.Transfer, location, details, bytes32(0));
        emit CustodyTransferred(batchId, msg.sender, to);
    }

    /// @notice Le détaillant marque le lot comme vendu.
    function markSold(uint256 batchId, string calldata location)
        external
        onlyRole(RETAILER_ROLE)
        batchExists(batchId)
        onlyHolder(batchId)
        onlyActive(batchId)
    {
        _batches[batchId].status = BatchStatus.Sold;
        _record(batchId, EventType.Sold, location, "Vendu au consommateur", bytes32(0));
    }

    // ------------------------------------------------------------------
    // Inspection & rappel
    // ------------------------------------------------------------------
    /// @notice Un inspecteur enregistre un contrôle officiel (à tout moment).
    function recordInspection(
        uint256 batchId,
        bool passed,
        string calldata location,
        string calldata details,
        bytes32 reportHash
    ) external onlyRole(INSPECTOR_ROLE) batchExists(batchId) {
        string memory d = string.concat(passed ? "[CONFORME] " : "[NON CONFORME] ", details);
        _record(batchId, EventType.Inspection, location, d, reportHash);
    }

    /// @notice Rappel sanitaire : le lot et tous ses lots dérivés (enfants,
    ///         petits-enfants…) sont bloqués. Fonctionne aussi sur un lot déjà
    ///         vendu ou transformé : ce sont justement ceux qu'il faut retrouver.
    function recallBatch(uint256 batchId, string calldata reason, bytes32 reportHash)
        external
        onlyRole(INSPECTOR_ROLE)
        batchExists(batchId)
    {
        if (_batches[batchId].status == BatchStatus.Recalled) revert AlreadyRecalled(batchId);
        _recall(batchId, reason, reportHash);
        _recallDescendants(batchId, reason, reportHash);
    }

    // ------------------------------------------------------------------
    // Lecture (gratuite, utilisée par la DApp consommateur)
    // ------------------------------------------------------------------
    function getBatch(uint256 batchId) external view batchExists(batchId) returns (Batch memory) {
        return _batches[batchId];
    }

    function getHistory(uint256 batchId) external view batchExists(batchId) returns (TraceEvent[] memory) {
        return _history[batchId];
    }

    function getHistoryLength(uint256 batchId) external view batchExists(batchId) returns (uint256) {
        return _history[batchId].length;
    }

    function getBatchesByActor(address actor) external view returns (uint256[] memory) {
        return _batchesByActor[actor];
    }

    /// @notice Adresses de tous les acteurs déjà inscrits (y compris révoqués), sans doublon.
    ///         Évite à la DApp de relire les événements depuis le déploiement, ce que
    ///         beaucoup de RPC publics refusent au-delà d'un certain nombre de blocs.
    function getParticipants() external view returns (address[] memory) {
        return _participantList;
    }

    /// @notice Lots [fromId, toId] (bornes ramenées à l'existant), pour les tableaux de bord.
    function getBatches(uint256 fromId, uint256 toId) external view returns (Batch[] memory list) {
        if (fromId == 0) fromId = 1;
        if (toId > batchCount) toId = batchCount;
        if (fromId > toId) return new Batch[](0);
        list = new Batch[](toId - fromId + 1);
        for (uint256 i = fromId; i <= toId; i++) list[i - fromId] = _batches[i];
    }

    /// @notice Lots fabriqués directement à partir de ce lot.
    function getChildren(uint256 batchId) external view batchExists(batchId) returns (uint256[] memory) {
        return _children[batchId];
    }

    /// @notice Tous les lots qui dérivent de ce lot, directement ou non (parcours en profondeur).
    ///         Sert à l'enquête : « quels produits contiennent ce lot contaminé ? »
    function getDescendants(uint256 batchId) external view batchExists(batchId) returns (uint256[] memory out) {
        out = new uint256[](_countDescendants(batchId));
        _fillDescendants(batchId, out, 0);
    }

    /// @notice Détenteurs successifs du lot, du créateur au détenteur actuel.
    ///         Sert à l'enquête : « qui a eu ce lot entre les mains ? »
    function getCustodians(uint256 batchId) external view batchExists(batchId) returns (address[] memory) {
        return _custodians[batchId];
    }

    /// @notice Remonte la généalogie : [lot, parent, grand-parent, …]
    function getLineage(uint256 batchId) external view batchExists(batchId) returns (uint256[] memory) {
        uint256 depth;
        for (uint256 b = batchId; b != 0; b = _batches[b].parentBatchId) depth++;
        uint256[] memory chain = new uint256[](depth);
        uint256 k;
        for (uint256 b = batchId; b != 0; b = _batches[b].parentBatchId) chain[k++] = b;
        return chain;
    }

    /// @notice Rôle "principal" d'un compte, pour l'affichage dans la DApp.
    function roleOf(address account) public view returns (string memory) {
        if (hasRole(DEFAULT_ADMIN_ROLE, account)) return "ADMIN";
        if (hasRole(INSPECTOR_ROLE, account)) return "INSPECTOR";
        if (hasRole(RETAILER_ROLE, account)) return "RETAILER";
        if (hasRole(DISTRIBUTOR_ROLE, account)) return "DISTRIBUTOR";
        if (hasRole(PROCESSOR_ROLE, account)) return "PROCESSOR";
        if (hasRole(FARMER_ROLE, account)) return "FARMER";
        return "NONE";
    }

    // ------------------------------------------------------------------
    // Internes
    // ------------------------------------------------------------------
    function _newBatch(
        string memory productName,
        string memory origin,
        uint256 quantity,
        string memory unit,
        uint256 parentBatchId
    ) internal returns (uint256 id) {
        id = ++batchCount;
        _batches[id] = Batch({
            id: id,
            productName: productName,
            origin: origin,
            quantity: quantity,
            unit: unit,
            creator: msg.sender,
            currentHolder: msg.sender,
            parentBatchId: parentBatchId,
            createdAt: uint64(block.timestamp),
            status: BatchStatus.Active
        });
        _batchesByActor[msg.sender].push(id);
        _custodians[id].push(msg.sender);
        if (parentBatchId != 0) _children[parentBatchId].push(id);
        emit BatchCreated(id, msg.sender, productName, parentBatchId);
    }

    function _record(
        uint256 batchId,
        EventType eventType,
        string memory location,
        string memory details,
        bytes32 dataHash
    ) internal {
        _history[batchId].push(TraceEvent({
            eventType: eventType,
            actor: msg.sender,
            timestamp: uint64(block.timestamp),
            location: location,
            details: details,
            dataHash: dataHash
        }));
        emit TraceEventRecorded(batchId, eventType, msg.sender, _history[batchId].length - 1);
    }

    function _recall(uint256 batchId, string memory reason, bytes32 reportHash) internal {
        _batches[batchId].status = BatchStatus.Recalled;
        _record(batchId, EventType.Recall, "", reason, reportHash);
        emit BatchRecalled(batchId, msg.sender, reason);
    }

    /// @dev Rappelle récursivement les descendants. Un lot déjà rappelé est
    ///      sauté avec tout son sous-arbre : il a été rappelé en cascade avant,
    ///      et un lot rappelé ne peut plus donner de nouveaux lots.
    function _recallDescendants(uint256 parentId, string memory reason, bytes32 reportHash) internal {
        uint256[] storage kids = _children[parentId];
        for (uint256 i; i < kids.length; i++) {
            uint256 k = kids[i];
            if (_batches[k].status == BatchStatus.Recalled) continue;
            _recall(k, string.concat("Lot parent #", _toString(parentId), " rappele: ", reason), reportHash);
            _recallDescendants(k, reason, reportHash);
        }
    }

    function _countDescendants(uint256 id) internal view returns (uint256 n) {
        uint256[] storage kids = _children[id];
        n = kids.length;
        for (uint256 i; i < kids.length; i++) n += _countDescendants(kids[i]);
    }

    function _fillDescendants(uint256 id, uint256[] memory out, uint256 k) internal view returns (uint256) {
        uint256[] storage kids = _children[id];
        for (uint256 i; i < kids.length; i++) {
            out[k++] = kids[i];
            k = _fillDescendants(kids[i], out, k);
        }
        return k;
    }

    function _requireKnownRole(bytes32 role) internal pure {
        require(
            role == FARMER_ROLE || role == PROCESSOR_ROLE || role == DISTRIBUTOR_ROLE ||
            role == RETAILER_ROLE || role == INSPECTOR_ROLE,
            "Unknown role"
        );
    }

    function _register(address account, bytes32 role, string memory name, string memory location) internal {
        _requireKnownRole(role);
        // Un seul rôle par acteur : on refuse plutôt que d'ajouter un 2e rôle
        if (participants[account].registered) revert AlreadyRegistered(account);
        if (!_everRegistered[account]) {
            _everRegistered[account] = true;
            _participantList.push(account);
        }
        participants[account] = Participant(name, location, true);
        _grantRole(role, account);
        emit ParticipantRegistered(account, role, name);
    }

    function _rank(address a) internal view returns (uint8) {
        if (hasRole(RETAILER_ROLE, a)) return 4;
        if (hasRole(DISTRIBUTOR_ROLE, a)) return 3;
        if (hasRole(PROCESSOR_ROLE, a)) return 2;
        if (hasRole(FARMER_ROLE, a)) return 1;
        return 0;
    }

    function _toString(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 len;
        for (uint256 t = v; t != 0; t /= 10) len++;
        bytes memory b = new bytes(len);
        while (v != 0) { b[--len] = bytes1(uint8(48 + v % 10)); v /= 10; }
        return string(b);
    }
}
