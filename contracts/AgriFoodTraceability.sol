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
    mapping(address => uint256[]) private _batchesByActor;

    // ------------------------------------------------------------------
    // Événements Solidity (indexables par la DApp)
    // ------------------------------------------------------------------
    event ParticipantRegistered(address indexed account, bytes32 indexed role, string name);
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

    // ------------------------------------------------------------------
    // Administration
    // ------------------------------------------------------------------
    /// @notice L'administrateur (autorité / consortium) enregistre un acteur.
    function registerParticipant(
        address account,
        bytes32 role,
        string calldata name,
        string calldata location
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(
            role == FARMER_ROLE || role == PROCESSOR_ROLE || role == DISTRIBUTOR_ROLE ||
            role == RETAILER_ROLE || role == INSPECTOR_ROLE,
            "Unknown role"
        );
        participants[account] = Participant(name, location, true);
        _grantRole(role, account);
        emit ParticipantRegistered(account, role, name);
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
    ///         (ex. lait -> fromage). Le lot parent passe au statut "Sold"
    ///         (consommé dans la transformation).
    function createDerivedBatch(
        uint256 parentBatchId,
        string calldata productName,
        uint256 quantity,
        string calldata unit,
        string calldata location,
        string calldata details,
        bytes32 dataHash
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

        _batches[parentBatchId].status = BatchStatus.Sold;
        _record(parentBatchId, EventType.Processing, location,
            string.concat("Transforme en lot #", _toString(id)), dataHash);
        return id;
    }

    /// @notice Le détenteur actuel ajoute un événement (stockage, contrôle, expédition…).
    function addTraceEvent(
        uint256 batchId,
        EventType eventType,
        string calldata location,
        string calldata details,
        bytes32 dataHash
    ) external batchExists(batchId) onlyHolder(batchId) onlyActive(batchId) {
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
    ) external batchExists(batchId) onlyHolder(batchId) onlyActive(batchId) {
        uint8 fromRank = _rank(msg.sender);
        uint8 toRank = _rank(to);
        if (to == msg.sender || toRank == 0 || toRank < fromRank) revert InvalidRecipient(to);

        _batches[batchId].currentHolder = to;
        _batchesByActor[to].push(batchId);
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

    /// @notice Rappel sanitaire : le lot et tous ses lots dérivés connus sont bloqués.
    function recallBatch(uint256 batchId, string calldata reason, bytes32 reportHash)
        external
        onlyRole(INSPECTOR_ROLE)
        batchExists(batchId)
    {
        _recall(batchId, reason, reportHash);
        // Propagation aux lots dérivés (descendants directs et indirects)
        for (uint256 i = batchId + 1; i <= batchCount; i++) {
            uint256 p = _batches[i].parentBatchId;
            if (p != 0 && _batches[p].status == BatchStatus.Recalled && _batches[i].status != BatchStatus.Recalled) {
                _recall(i, string.concat("Lot parent #", _toString(p), " rappele: ", reason), reportHash);
            }
        }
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
