const BOARD_SIZE = 10;
const SHIP_DEFINITIONS = [
	{ id: "carrier", name: "Carrier", size: 5, fallback: "🚢" },
	{ id: "battleship", name: "Battleship", size: 4, fallback: "🚢" },
	{ id: "cruiser", name: "Cruiser", size: 3, fallback: "🛥️" },
	{ id: "submarine", name: "Submarine", size: 3, fallback: "🤿" },
	{ id: "destroyer", name: "Destroyer", size: 2, fallback: "⚓" },
];
const LETTERS = "ABCDEFGHIJ";
const SHIP_ART = {
	usa: {
		carrier: "US-AircraftCarrier.png",
		battleship: "US-Destroyer.png",
		cruiser: "US-Destroyer.png",
		submarine: "US-Sub.png",
		destroyer: "US-Destroyer.png",
		aircraft: "FA 18.png",
		helicopter: "Helicopter.png",
	},
	russia: {
		carrier: "RU-AircraftCarrier.png",
		battleship: "RU-Destroyer.png",
		cruiser: "RU-Cruiser.png",
		submarine: "RU-SubMarine.png",
		destroyer: "RU-SpeedBoat.png",
		aircraft: "Su-33.png",
		helicopter: "Helicopter.png",
	},
};
const NATIONS = {
	usa: {
		name: "United States",
		flag: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/svg/1f1fa-1f1f8.svg",
		emoji: "🇺🇸",
	},
	russia: {
		name: "Russia",
		flag: "https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/svg/1f1f7-1f1fa.svg",
		emoji: "🇷🇺",
	},
};

let supabaseClient = null;
let onlineGameId = null;
let onlineUserId = null;
let onlineMode = false;
let onlineBusy = false;
let onlinePollTimer = null;

const state = {
	phase: "setup",
	nation: "usa",
	orientation: "horizontal",
	selectedShip: "carrier",
	playerShips: [],
	enemyShips: [],
	playerShots: new Set(),
	enemyShots: new Set(),
	playerTurn: true,
	hits: 0,
	misses: 0,
	previewCells: [],
	previewValid: true,
	drag: null,
	dragPreview: null,
	animateShipId: null,
	airstrikeUsed: false,
	helicopterUsed: false,
	torpedoesUsed: 0,
	activeAbility: null,
	abilityTargets: [],
	abilityResolving: false,
	revealedEnemyCells: new Set(),
	scannedCells: new Set(),
};

const elements = {
	playerBoard: document.querySelector("#player-board"),
	enemyBoard: document.querySelector("#enemy-board"),
	fleetList: document.querySelector("#fleet-list"),
	startButton: document.querySelector("#start-button"),
	directionButton: document.querySelector("#direction-button"),
	directionIcon: document.querySelector("#direction-icon"),
	directionName: document.querySelector("#direction-name"),
	randomButton: document.querySelector("#random-button"),
	clearButton: document.querySelector("#clear-button"),
	placementTools: document.querySelector("#placement-tools"),
	battleTools: document.querySelector("#battle-tools"),
	phaseLabel: document.querySelector("#phase-label"),
	stepLabel: document.querySelector("#step-label"),
	panelTitle: document.querySelector("#panel-title"),
	panelCopy: document.querySelector("#panel-copy"),
	footnoteText: document.querySelector("#footnote-text"),
	turnMessage: document.querySelector("#turn-message"),
	hitsCount: document.querySelector("#hits-count"),
	missesCount: document.querySelector("#misses-count"),
	enemyCard: document.querySelector("#enemy-card"),
	playerSubtitle: document.querySelector("#player-subtitle"),
	enemySubtitle: document.querySelector("#enemy-subtitle"),
	playerFlag: document.querySelector("#player-flag"),
	enemyFlag: document.querySelector("#enemy-flag"),
	missionLayer: document.querySelector("#mission-layer"),
	airstrikeButton: document.querySelector("#airstrike-button"),
	torpedoButton: document.querySelector("#torpedo-button"),
	reconButton: document.querySelector("#recon-button"),
	abilityConfirmRow: document.querySelector("#ability-confirm-row"),
	abilitySelectionCount: document.querySelector("#ability-selection-count"),
	abilityConfirmButton: document.querySelector("#ability-confirm-button"),
	abilityCancelButton: document.querySelector("#ability-cancel-button"),
	multiplayerPanel: document.querySelector("#multiplayer-panel"),
	fleetSetupControls: document.querySelector("#fleet-setup-controls"),
	createRoomButton: document.querySelector("#create-room-button"),
	joinRoomButton: document.querySelector("#join-room-button"),
	roomCodeInput: document.querySelector("#room-code-input"),
	roomCodeCard: document.querySelector("#room-code-card"),
	roomCodeValue: document.querySelector("#room-code-value"),
	copyRoomCodeButton: document.querySelector("#copy-room-code"),
	onlineStatus: document.querySelector("#online-status"),
	soloModeButton: document.querySelector("#solo-mode-button"),
	switchModeButton: document.querySelector("#switch-mode-button"),
};

function setOnlineStatus(message) {
	elements.onlineStatus.textContent = message;
}

function getSupabaseClient() {
	if (supabaseClient) return supabaseClient;
	const config = window.FLEET_SUPABASE_CONFIG;
	if (!config?.url || config.url.includes("YOUR_PROJECT_ID") || !config.anonKey || config.anonKey.includes("YOUR_SUPABASE")) {
		throw new Error("Add your Supabase URL and anon key in assets/supabase-config.js first.");
	}
	if (!window.supabase?.createClient) throw new Error("Supabase's browser script did not load. Check the connection and reload.");
	supabaseClient = window.supabase.createClient(config.url, config.anonKey, {
		auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
	});
	return supabaseClient;
}

async function getPlayerId() {
	const client = getSupabaseClient();
	let { data: { session }, error } = await client.auth.getSession();
	if (error) throw error;
	if (!session) {
		({ data: { session }, error } = await client.auth.signInAnonymously());
		if (error) throw error;
	}
	if (!session?.user?.id) throw new Error("Anonymous sign-in did not hand us a player ID.");
	return session.user.id;
}

async function fleetRequest(action, payload = {}, { sync = true } = {}) {
	const client = getSupabaseClient();
	if (!onlineUserId) onlineUserId = await getPlayerId();
	const { data, error } = await client.functions.invoke("fleet-game", {
		body: { action, game_id: onlineGameId, nation: state.nation, ...payload },
	});
	if (error) throw new Error(data?.error ?? error.message ?? "Supabase rejected that move.");
	if (data?.error) throw new Error(data.error);
	if (sync && data?.state) syncOnlineGame(data.state);
	return data;
}

function stopOnlinePolling() {
	if (onlinePollTimer) window.clearInterval(onlinePollTimer);
	onlinePollTimer = null;
}

function startOnlinePolling() {
	stopOnlinePolling();
	onlinePollTimer = window.setInterval(async () => {
		if (!onlineMode || !onlineGameId || onlineBusy) return;
		try {
			await fleetRequest("state");
		} catch (error) {
			setOnlineStatus(error.message);
		}
	}, 1800);
}

function syncOnlineGame(snapshot, message = null) {
	if (!snapshot) return;
	const oldPhase = state.phase;
	state.nation = snapshot.nation;
	state.phase = snapshot.status === "battle" ? "battle" : snapshot.status === "finished" ? "over" : "setup";
	state.playerTurn = snapshot.status === "battle" && snapshot.turn_user_id === onlineUserId;
	state.playerShips = (snapshot.own_fleet ?? []).map((ship) => ({
		...ship,
		cells: ship.cells ?? [],
		hits: new Set(ship.hits ?? []),
	}));
	state.enemyShips = (snapshot.enemy_fleet ?? []).map((ship) => ({
		...ship,
		cells: ship.cells ?? [],
		hits: new Set(ship.hits ?? []),
	}));
	state.playerShots = new Set((snapshot.shots ?? []).map((shot) => cellKey(shot.row, shot.col)));
	state.enemyShots = new Set((snapshot.incoming ?? []).map((shot) => cellKey(shot.row, shot.col)));
	state.hits = (snapshot.shots ?? []).filter((shot) => shot.hit).length;
	state.misses = (snapshot.shots ?? []).filter((shot) => !shot.hit).length;
	state.airstrikeUsed = snapshot.airstrike_used;
	state.helicopterUsed = snapshot.recon_used;
	state.torpedoesUsed = snapshot.torpedoes_used;
	state.revealedEnemyCells = new Set(snapshot.recon_contact ? [cellKey(snapshot.recon_contact.row, snapshot.recon_contact.col)] : []);
	state.scannedCells = new Set();
	if (snapshot.recon_origin) {
		const { row, col } = snapshot.recon_origin;
		for (const key of [cellKey(row, col), cellKey(row, col + 1), cellKey(row + 1, col), cellKey(row + 1, col + 1)]) state.scannedCells.add(key);
	}
	state.activeAbility = null;
	state.abilityTargets = [];
	state.abilityResolving = false;
	elements.multiplayerPanel.classList.toggle("is-in-game", state.phase === "battle" || state.phase === "over");
	elements.fleetSetupControls.classList.toggle("is-hidden", state.phase === "battle" || state.phase === "over");
	elements.placementTools.classList.toggle("is-hidden", state.phase === "battle" || state.phase === "over");
	elements.battleTools.classList.toggle("is-hidden", state.phase !== "battle" && state.phase !== "over");
	elements.enemyCard.classList.toggle("is-muted", snapshot.guest_id === null);
	elements.startButton.disabled = snapshot.own_ready || snapshot.status === "battle" || snapshot.status === "finished";
	elements.startButton.innerHTML = snapshot.own_ready
		? 'Waiting for opponent <span aria-hidden="true">…</span>'
		: 'Deploy fleet <span aria-hidden="true">→</span>';
	elements.phaseLabel.textContent = snapshot.status === "lobby" ? "ROOM OPEN" : snapshot.status === "placement" ? "FLEET SETUP" : snapshot.status === "finished" ? (snapshot.winner_id === onlineUserId ? "VICTORY" : "DEFEAT") : state.playerTurn ? "YOUR TURN" : "OPPONENT TURN";
	elements.stepLabel.innerHTML = snapshot.status === "battle" || snapshot.status === "finished" ? "PHASE 02 <span>/ BATTLE</span>" : "PHASE 01 <span>/ DEPLOY</span>";
	elements.panelTitle.textContent = snapshot.status === "lobby" ? "Room is open" : snapshot.status === "placement" ? "Deploy your fleet" : snapshot.status === "finished" ? (snapshot.winner_id === onlineUserId ? "You got the fleet." : "Other captain got you.") : state.playerTurn ? "Your move" : "Enemy move";
	elements.panelCopy.textContent = snapshot.status === "lobby" ? "Share the room code, then get your ships ready." : snapshot.status === "placement" ? "Place your fleet and deploy. The match starts when both are ready." : "Every move gets checked by the server. No browser-side magic tricks.";
	elements.playerSubtitle.textContent = snapshot.own_ready ? "FLEET DEPLOYED" : state.phase === "battle" || state.phase === "over" ? "YOUR FLEET" : "PLACE YOUR FLEET";
	elements.enemySubtitle.textContent = snapshot.guest_id === null ? "WAITING FOR CAPTAIN" : state.phase === "battle" ? "CLICK TO FIRE" : state.phase === "over" ? "BATTLE COMPLETE" : snapshot.enemy_ready ? "ENEMY FLEET READY" : "ENEMY DEPLOYING";
	elements.footnoteText.textContent = `Room ${snapshot.room_code} · ${state.playerTurn ? "your turn" : "opponent's turn"}`;
	updateNationUI(snapshot.enemy_nation ?? null);
	if (message) elements.turnMessage.textContent = message;
	else if (state.phase === "battle") elements.turnMessage.textContent = state.playerTurn ? "Your turn — pick a target or use a fleet ability." : "Waiting for the other captain to make a move.";
	else if (state.phase === "over") elements.turnMessage.textContent = snapshot.winner_id === onlineUserId ? "Match won." : "Match lost.";
	else if (snapshot.own_ready) elements.turnMessage.textContent = "Fleet deployed. Waiting for the other captain.";
	else if (snapshot.status === "lobby") elements.turnMessage.textContent = "Room created. Share the code with a friend.";
	elements.onlineStatus.textContent = `Room ${snapshot.room_code} · ${snapshot.status === "battle" ? (state.playerTurn ? "your turn" : "their turn") : snapshot.status}`;
	elements.switchModeButton.classList.toggle("is-hidden", onlineMode || state.phase !== "setup");
	renderFleet();
	renderBoards();
	if (state.phase === "over" && oldPhase !== "over") finishGame(snapshot.winner_id === onlineUserId);
}

async function createOnlineRoom() {
	try {
		setOnlineBusy(true);
		onlineUserId = await getPlayerId();
		const data = await fleetRequest("create", {}, { sync: false });
		onlineGameId = data.state.game_id;
		onlineMode = true;
	localStorage.setItem("fleet-online-game-id", onlineGameId);
	localStorage.setItem("fleet-online-room-code", data.state.room_code);
		elements.roomCodeValue.textContent = data.state.room_code;
		elements.roomCodeCard.classList.remove("is-hidden");
		elements.roomCodeInput.value = data.state.room_code;
		elements.fleetSetupControls.classList.remove("is-hidden");
		elements.panelTitle.textContent = "Room is open";
		syncOnlineGame(data.state, "Room made. Share the code, then place your fleet.");
		startOnlinePolling();
	} catch (error) {
		setOnlineStatus(error.message);
	} finally {
		setOnlineBusy(false);
	}
}

async function joinOnlineRoom() {
	const code = elements.roomCodeInput.value.trim().toUpperCase();
	if (!code) {
		setOnlineStatus("Need a room code. The empty string is not a captain.");
		return;
	}
	try {
		setOnlineBusy(true);
		onlineUserId = await getPlayerId();
		const data = await fleetRequest("join", { code }, { sync: false });
		onlineGameId = data.state.game_id;
		onlineMode = true;
	localStorage.setItem("fleet-online-game-id", onlineGameId);
	localStorage.setItem("fleet-online-room-code", data.state.room_code);
		elements.roomCodeValue.textContent = data.state.room_code;
		elements.roomCodeCard.classList.remove("is-hidden");
		elements.fleetSetupControls.classList.remove("is-hidden");
		syncOnlineGame(data.state, "Room joined. Place your fleet; no collision insurance included.");
		startOnlinePolling();
	} catch (error) {
		setOnlineStatus(error.message);
	} finally {
		setOnlineBusy(false);
	}
}

function setOnlineBusy(busy) {
	elements.createRoomButton.disabled = busy || onlineMode;
	elements.joinRoomButton.disabled = busy || onlineMode;
	elements.roomCodeInput.disabled = busy || onlineMode;
	elements.soloModeButton.disabled = busy;
}

function startSoloMode() {
	stopOnlinePolling();
	onlineMode = false;
	onlineGameId = null;
	onlineUserId = null;
	localStorage.removeItem("fleet-online-game-id");
	localStorage.removeItem("fleet-online-room-code");
	resetGame();
	elements.multiplayerPanel.classList.add("is-hidden");
	elements.fleetSetupControls.classList.remove("is-hidden");
	elements.battleTools.classList.add("is-hidden");
	elements.placementTools.classList.remove("is-hidden");
	elements.panelTitle.textContent = "Place your fleet";
	elements.panelCopy.textContent = "Solo mode. The computer still thinks it is very clever.";
	elements.onlineStatus.textContent = "Playing locally against the computer.";
	elements.switchModeButton.classList.remove("is-hidden");
}

function backToRoomLobby() {
	stopOnlinePolling();
	onlineMode = false;
	onlineGameId = null;
	onlineUserId = null;
	localStorage.removeItem("fleet-online-game-id");
	localStorage.removeItem("fleet-online-room-code");
	resetGame();
	elements.multiplayerPanel.classList.remove("is-hidden", "is-in-game");
	elements.fleetSetupControls.classList.add("is-hidden");
	elements.roomCodeCard.classList.add("is-hidden");
	elements.roomCodeInput.value = "";
	elements.phaseLabel.textContent = "CHOOSE GAME MODE";
	elements.stepLabel.innerHTML = "PHASE 00 <span>/ MODE</span>";
	elements.panelTitle.textContent = "Pick a battle";
	elements.panelCopy.textContent = "Create a room or join a friend. The browser is not the referee.";
	elements.onlineStatus.textContent = "Two players. One ocean. Questionable diplomacy.";
	elements.switchModeButton.classList.add("is-hidden");
	setOnlineBusy(false);
}

async function initMultiplayerLobby() {
	const config = window.FLEET_SUPABASE_CONFIG;
	const configured = Boolean(config?.url && !config.url.includes("YOUR_PROJECT_ID") && config.anonKey && !config.anonKey.includes("YOUR_SUPABASE"));
	elements.phaseLabel.textContent = "CHOOSE GAME MODE";
	elements.stepLabel.innerHTML = "PHASE 00 <span>/ MODE</span>";
	elements.panelTitle.textContent = "Pick a battle";
	elements.panelCopy.textContent = "Create a room or join a friend. The browser is not the referee.";
	if (!configured) {
		elements.createRoomButton.disabled = true;
		elements.joinRoomButton.disabled = true;
		setOnlineStatus("Supabase is not wired up yet. Add the public URL + anon key, or hit solo.");
		return;
	}
	try {
		const savedGameId = localStorage.getItem("fleet-online-game-id");
		const savedCode = localStorage.getItem("fleet-online-room-code");
		if (!savedGameId || !savedCode) return;
		const client = getSupabaseClient();
		const { data: { session } } = await client.auth.getSession();
		if (!session?.user?.id) return;
		onlineUserId = session.user.id;
		onlineGameId = savedGameId;
		onlineMode = true;
		const data = await fleetRequest("state", {}, { sync: false });
		elements.roomCodeValue.textContent = data.state.room_code;
		elements.roomCodeCard.classList.remove("is-hidden");
		elements.fleetSetupControls.classList.remove("is-hidden");
		syncOnlineGame(data.state, "Room restored. The ocean did not move while you were gone.");
		setOnlineBusy(false);
		startOnlinePolling();
	} catch (error) {
		onlineMode = false;
		onlineGameId = null;
		onlineUserId = null;
		localStorage.removeItem("fleet-online-game-id");
		localStorage.removeItem("fleet-online-room-code");
		setOnlineStatus(error.message);
	}
}

function cellKey(row, col) {
	return `${row},${col}`;
}

function getShipAt(ships, key) {
	return ships.find((ship) => ship.cells.includes(key));
}

function makeBoard(board, side) {
	board.replaceChildren();
	const frame = board.closest(".board-frame");
	const topAxis = frame.querySelector(".axis-top");
	const leftAxis = frame.querySelector(".axis-left");
	topAxis.replaceChildren();
	leftAxis.replaceChildren();
	for (let index = 0; index < BOARD_SIZE; index += 1) {
		const columnLabel = document.createElement("span");
		columnLabel.textContent = String(index + 1);
		topAxis.append(columnLabel);
		const rowLabel = document.createElement("span");
		rowLabel.textContent = LETTERS[index];
		leftAxis.append(rowLabel);
	}
	for (let row = 0; row < BOARD_SIZE; row += 1) {
		for (let col = 0; col < BOARD_SIZE; col += 1) {
			const cell = document.createElement("button");
			cell.type = "button";
			cell.className = "cell";
			cell.dataset.row = String(row);
			cell.dataset.col = String(col);
			cell.setAttribute("role", "gridcell");
			cell.setAttribute("aria-label", `${LETTERS[row]}${String(col + 1).padStart(2, "0")}`);
			if (side === "player") {
				cell.addEventListener("click", () => placeSelectedShip(row, col));
				cell.addEventListener("mouseenter", () => showPlacementPreview(row, col));
				cell.addEventListener("contextmenu", (event) => {
					event.preventDefault();
					toggleOrientation();
					showPlacementPreview(row, col);
				});
			} else {
				cell.addEventListener("click", () => fireAt(row, col));
			}
			board.append(cell);
		}
	}
	const fleetOverlay = document.createElement("div");
	fleetOverlay.className = "fleet-overlay";
	fleetOverlay.setAttribute("aria-hidden", "true");
	board.append(fleetOverlay);
}

function renderFleet() {
	elements.fleetList.replaceChildren();
	for (const definition of SHIP_DEFINITIONS) {
		const ship = state.playerShips.find((placed) => placed.id === definition.id);
		const button = document.createElement("button");
		button.type = "button";
		button.className = "fleet-item";
		if (ship) button.classList.add("is-placed");
		if (state.selectedShip === definition.id && !ship && state.phase === "setup") button.classList.add("is-selected");
		button.disabled = Boolean(ship) || state.phase !== "setup";
		button.setAttribute("aria-pressed", String(state.selectedShip === definition.id));
		const silhouette = document.createElement("span");
		silhouette.className = `ship-icon-frame ship-${definition.size}`;
		silhouette.setAttribute("aria-hidden", "true");
		const iconFallback = document.createElement("span");
		iconFallback.className = "ship-icon-fallback";
		iconFallback.textContent = definition.fallback;
		const shipIcon = document.createElement("img");
		shipIcon.className = "ship-icon-image";
		shipIcon.alt = "";
		shipIcon.loading = "eager";
		shipIcon.addEventListener("load", () => silhouette.classList.add("has-image"), { once: true });
		shipIcon.addEventListener("error", () => silhouette.classList.add("image-error"), { once: true });
		shipIcon.src = getShipImagePath(definition.id, state.nation);
		if (shipIcon.complete && shipIcon.naturalWidth > 0) silhouette.classList.add("has-image");
		silhouette.append(iconFallback, shipIcon);
		const info = document.createElement("span");
		info.className = "fleet-info";
		const name = document.createElement("span");
		name.className = "fleet-name";
		name.textContent = definition.name;
		const length = document.createElement("span");
		length.className = "fleet-length";
		length.textContent = `${definition.size} CELLS`;
		info.append(name, length);
		const status = document.createElement("span");
		status.className = "fleet-status";
		status.textContent = ship ? "✓" : "＋";
		button.append(silhouette, info, status);
		button.addEventListener("click", () => {
			state.selectedShip = definition.id;
			renderFleet();
			clearPreview();
		});
		elements.fleetList.append(button);
	}
}

function getShipImagePath(shipId, nationId) {
	const imageName = shipId === "plane" ? SHIP_ART[nationId].aircraft : SHIP_ART[nationId][shipId];
	return `assets/images/${encodeURIComponent(imageName)}`;
}

function updateNationUI(enemyNationId = null) {
	const playerNation = NATIONS[state.nation];
	const enemyNation = NATIONS[enemyNationId ?? (state.nation === "usa" ? "russia" : "usa")];
	for (const option of document.querySelectorAll(".nation-option")) {
		option.disabled = state.phase !== "setup" || onlineMode;
		const isSelected = option.dataset.nation === state.nation;
		option.classList.toggle("is-selected", isSelected);
		option.setAttribute("aria-pressed", String(isSelected));
	}
	setFlag(elements.playerFlag, playerNation);
	setFlag(elements.enemyFlag, enemyNation);
}

function setFlag(container, nation) {
	const image = container.querySelector(".nation-flag-image");
	const fallback = container.querySelector(".flag-fallback");
	container.setAttribute("aria-label", `${nation.name} flag`);
	fallback.textContent = nation.emoji;
	container.classList.remove("has-image", "image-error");
	image.src = nation.flag;
	image.alt = "";
	image.onload = () => container.classList.add("has-image");
	image.onerror = () => container.classList.add("image-error");
}

function renderBoards() {
	const playerShots = state.playerShots;
	const enemyShots = state.enemyShots;
	for (const cell of elements.playerBoard.querySelectorAll(".cell")) {
		const key = cellKey(Number(cell.dataset.row), Number(cell.dataset.col));
		const ship = getShipAt(state.playerShips, key);
		const wasShot = enemyShots.has(key);
		cell.className = "cell";
		cell.disabled = state.phase !== "setup";
		if (ship) cell.classList.add("has-ship");
		if (wasShot) cell.classList.add(ship ? "is-hit" : "is-miss");
		if (state.phase === "setup" && state.previewCells.includes(key)) {
			cell.classList.add(state.previewValid ? "preview-valid" : "preview-invalid");
		}
	}

	for (const cell of elements.enemyBoard.querySelectorAll(".cell")) {
		const key = cellKey(Number(cell.dataset.row), Number(cell.dataset.col));
		const ship = getShipAt(state.enemyShips, key);
		const wasShot = playerShots.has(key);
		cell.className = "cell enemy-cell";
		cell.removeAttribute("data-target-index");
		cell.disabled = state.phase !== "battle" || !state.playerTurn || state.abilityResolving || wasShot;
		if (wasShot) cell.classList.add(ship ? "is-hit" : "is-miss");
		if (state.phase === "battle" && !wasShot) cell.classList.add("is-targetable");
		if (state.scannedCells.has(key)) cell.classList.add("is-scanned");
		if (state.revealedEnemyCells.has(key) && !wasShot) cell.classList.add("is-recon-contact");
		const selectedTarget = state.abilityTargets.findIndex((target) => target.key === key);
		if (selectedTarget >= 0) {
			cell.classList.add("is-ability-target");
			cell.dataset.targetIndex = String(selectedTarget + 1);
		}
	}
	renderShipModels(elements.playerBoard, state.playerShips, true, state.nation);
	renderShipModels(elements.enemyBoard, state.enemyShips, false, state.nation === "usa" ? "russia" : "usa");
	renderAbilityControls();
	elements.hitsCount.textContent = String(state.hits);
	elements.missesCount.textContent = String(state.misses);
}

function renderAbilityControls() {
	if (!elements.airstrikeButton) return;
	const carrier = state.playerShips.find((ship) => ship.id === "carrier");
	const submarine = state.playerShips.find((ship) => ship.id === "submarine");
	const canChoose = state.phase === "battle" && state.playerTurn && !state.abilityResolving;
	elements.airstrikeButton.disabled = !canChoose || !carrier || carrier.hits.size >= carrier.size || state.airstrikeUsed;
	elements.torpedoButton.disabled = !canChoose || !submarine || submarine.hits.size >= submarine.size || state.torpedoesUsed >= 2;
	elements.reconButton.disabled = !canChoose || !carrier || carrier.hits.size >= carrier.size || state.helicopterUsed;
	elements.airstrikeButton.classList.toggle("is-active", state.activeAbility === "airstrike");
	elements.torpedoButton.classList.toggle("is-active", state.activeAbility === "torpedo");
	elements.reconButton.classList.toggle("is-active", state.activeAbility === "recon");
	elements.airstrikeButton.querySelector("small").textContent = state.airstrikeUsed ? "Used this round" : carrier?.hits.size >= carrier?.size ? "Carrier disabled" : "Choose 3 targets";
	elements.torpedoButton.querySelector("small").textContent = submarine?.hits.size >= submarine?.size
		? "Submarine sunk"
		: state.torpedoesUsed >= 2 ? "No torpedoes left" : `${2 - state.torpedoesUsed} torpedo${state.torpedoesUsed === 1 ? "" : "es"} left`;
	elements.reconButton.querySelector("small").textContent = state.helicopterUsed ? "Used this round" : carrier?.hits.size >= carrier?.size ? "Carrier disabled" : "Scan 2 × 2 once";
	elements.abilityConfirmRow.classList.toggle("is-hidden", !state.activeAbility);
	elements.abilityConfirmButton.classList.toggle("is-hidden", state.activeAbility !== "airstrike");
	elements.abilityCancelButton.classList.toggle("is-hidden", !state.activeAbility || state.abilityResolving);
	if (state.activeAbility === "airstrike") {
		elements.abilitySelectionCount.textContent = `${state.abilityTargets.length} / 3 positions selected`;
		elements.abilityConfirmButton.disabled = state.abilityTargets.length !== 3 || state.abilityResolving;
	} else if (state.activeAbility === "torpedo") {
		elements.abilitySelectionCount.textContent = "Choose a row to sweep";
	} else if (state.activeAbility === "recon") {
		elements.abilitySelectionCount.textContent = "Choose the corner of a 2 × 2 scan";
	}
	for (const cell of elements.enemyBoard.querySelectorAll(".cell")) {
		const wasShot = state.playerShots.has(cellKey(Number(cell.dataset.row), Number(cell.dataset.col)));
		cell.disabled = state.phase !== "battle" || !state.playerTurn || state.abilityResolving || wasShot;
	}
}

function renderShipModels(board, ships, revealAll, nationId) {
	const overlay = board.querySelector(".fleet-overlay");
	overlay.replaceChildren();
	for (const ship of ships) {
		if (!revealAll && ship.hits.size !== ship.size) continue;
		const [row, col] = ship.cells[0].split(",").map(Number);
		const isVertical = ship.orientation === "vertical";
		const model = document.createElement("span");
		const dragPreview = state.dragPreview?.shipId === ship.id ? state.dragPreview : null;
		const displayRow = dragPreview?.valid ? dragPreview.row : row;
		const displayCol = dragPreview?.valid ? dragPreview.col : col;
		model.className = `ship-model ship-model-${ship.id}${isVertical ? " is-vertical" : ""}${state.animateShipId === ship.id ? " is-newly-placed" : ""}${dragPreview?.started ? " is-dragging" : ""}`;
		model.dataset.shipId = ship.id;
		model.setAttribute("aria-hidden", "true");
		model.style.gridColumn = `${displayCol + 1} / span ${isVertical ? 1 : ship.size}`;
		model.style.gridRow = `${displayRow + 1} / span ${isVertical ? ship.size : 1}`;
		const image = document.createElement("img");
		image.className = "ship-art";
		image.alt = "";
		image.draggable = false;
		image.style.width = isVertical ? `${ship.size * 100}%` : "100%";
		image.style.height = isVertical ? `${100 / ship.size}%` : "100%";
		image.onerror = () => model.classList.add("image-error");
		image.src = getShipImagePath(ship.id, nationId);
		model.append(image);

		if (ship.id === "carrier") {
			appendCarrierAircraft(model, nationId, isVertical, ship.size);
		}
		if (board === elements.playerBoard) {
			model.addEventListener("contextmenu", (event) => {
				event.preventDefault();
				event.stopPropagation();
				rotatePlacedShip(ship.id);
			});
			model.addEventListener("pointerdown", (event) => beginShipDrag(event, ship, board));
		}
		overlay.append(model);
	}
}

function appendCarrierAircraft(model, nationId, isVertical, shipSize) {
	const art = SHIP_ART[nationId];
	for (let index = 0; index < 2; index += 1) {
		const aircraft = document.createElement("img");
		aircraft.className = `carrier-aircraft aircraft-${index + 1}`;
		aircraft.alt = "";
		aircraft.draggable = false;
		aircraft.onerror = () => aircraft.remove();
		aircraft.src = `assets/images/${encodeURIComponent(art.aircraft)}`;
		aircraft.style.width = isVertical ? "65%" : `${65 / shipSize}%`;
		aircraft.style.height = isVertical ? `${55 / shipSize}%` : "70%";
		if (isVertical) aircraft.classList.add("is-vertical");
		model.append(aircraft);
	}
	if (art.helicopter) {
		const helicopter = document.createElement("img");
		helicopter.className = "carrier-helicopter";
		helicopter.alt = "";
		helicopter.draggable = false;
		helicopter.onerror = () => helicopter.remove();
		helicopter.src = `assets/images/${encodeURIComponent(art.helicopter)}`;
		helicopter.style.width = isVertical ? "65%" : `${65 / shipSize}%`;
		helicopter.style.height = isVertical ? `${55 / shipSize}%` : "70%";
		if (isVertical) helicopter.classList.add("is-vertical");
		model.append(helicopter);
	}
}

function clearPreview() {
	state.previewCells = [];
	state.previewValid = true;
	renderBoards();
}

function calculatePlacement(row, col, shipSize, orientation = state.orientation) {
	return Array.from({ length: shipSize }, (_, index) => {
		const nextRow = row + (orientation === "vertical" ? index : 0);
		const nextCol = col + (orientation === "horizontal" ? index : 0);
		return { row: nextRow, col: nextCol, key: cellKey(nextRow, nextCol) };
	});
}

function isValidPlacement(cells, ignoreShipId = null) {
	const occupied = new Set(state.playerShips.filter((ship) => ship.id !== ignoreShipId).flatMap((ship) => ship.cells));
	return cells.every(({ row, col, key }) => row >= 0 && col >= 0 && row < BOARD_SIZE && col < BOARD_SIZE && !occupied.has(key));
}

function showPlacementPreview(row, col) {
	if (state.phase !== "setup") return;
	const definition = SHIP_DEFINITIONS.find((ship) => ship.id === state.selectedShip);
	if (!definition || state.playerShips.some((ship) => ship.id === definition.id)) return;
	const cells = calculatePlacement(row, col, definition.size);
	state.previewValid = isValidPlacement(cells);
	state.previewCells = cells.map(({ key }) => key);
	renderBoards();
}

function toggleOrientation() {
	state.orientation = state.orientation === "horizontal" ? "vertical" : "horizontal";
	elements.directionIcon.textContent = state.orientation === "horizontal" ? "↔" : "↕";
	elements.directionName.textContent = state.orientation.toUpperCase();
}

function rotatePlacedShip(shipId) {
	if (state.phase !== "setup") return;
	const ship = state.playerShips.find((placed) => placed.id === shipId);
	if (!ship) return;
	const [row, col] = ship.cells[0].split(",").map(Number);
	const orientation = ship.orientation === "horizontal" ? "vertical" : "horizontal";
	const cells = calculatePlacement(row, col, ship.size, orientation);
	if (!isValidPlacement(cells, ship.id)) {
		elements.footnoteText.textContent = "It cannot rotate there — move it away from the edge or another unit first.";
		return;
	}
	ship.orientation = orientation;
	ship.cells = cells.map(({ key }) => key);
	state.previewCells = [];
	state.previewValid = true;
	elements.footnoteText.textContent = `${ship.name} rotated. Drag to reposition.`;
	animateShipPlacement(ship.id);
	renderBoards();
}

function getCellAtPoint(clientX, clientY, board) {
	const rect = board.getBoundingClientRect();
	if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) return null;
	const col = Math.floor(((clientX - rect.left) / rect.width) * BOARD_SIZE);
	const row = Math.floor(((clientY - rect.top) / rect.height) * BOARD_SIZE);
	return { row, col };
}

function beginShipDrag(event, ship, board) {
	if (state.phase !== "setup" || event.button !== 0) return;
	event.preventDefault();
	event.stopPropagation();
	const point = getCellAtPoint(event.clientX, event.clientY, board);
	if (!point) return;
	const [anchorRow, anchorCol] = ship.cells[0].split(",").map(Number);
	state.drag = {
		shipId: ship.id,
		pointerId: event.pointerId,
		startX: event.clientX,
		startY: event.clientY,
		offsetRow: ship.orientation === "vertical" ? point.row - anchorRow : 0,
		offsetCol: ship.orientation === "horizontal" ? point.col - anchorCol : 0,
		board,
		started: false,
	};
}

function moveDraggedShip(event) {
	const drag = state.drag;
	if (!drag || event.pointerId !== drag.pointerId || state.phase !== "setup") return;
	if (!drag.started && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
	drag.started = true;
	event.preventDefault();
	const ship = state.playerShips.find((placed) => placed.id === drag.shipId);
	const point = getCellAtPoint(event.clientX, event.clientY, drag.board);
	if (!ship || !point) {
		state.dragPreview = { shipId: drag.shipId, started: true, valid: false, cells: [] };
		state.previewCells = [];
		renderBoards();
		return;
	}
	const row = point.row - drag.offsetRow;
	const col = point.col - drag.offsetCol;
	const cells = calculatePlacement(row, col, ship.size, ship.orientation);
	const valid = isValidPlacement(cells, ship.id);
	state.dragPreview = { shipId: ship.id, row, col, cells, valid, started: true };
	state.previewCells = cells.map(({ key }) => key);
	state.previewValid = valid;
	renderBoards();
}

function finishShipDrag(event) {
	const drag = state.drag;
	if (!drag || (event && event.pointerId !== drag.pointerId)) return;
	if (drag.started) {
		const ship = state.playerShips.find((placed) => placed.id === drag.shipId);
		if (ship && state.dragPreview?.valid) {
			ship.cells = state.dragPreview.cells.map(({ key }) => key);
			elements.footnoteText.textContent = `${ship.name} moved to a new position.`;
			animateShipPlacement(ship.id);
		} else if (ship) {
			elements.footnoteText.textContent = "That position is blocked or off the grid. Unit returned to its last position.";
		}
	}
	state.drag = null;
	state.dragPreview = null;
	state.previewCells = [];
	state.previewValid = true;
	renderBoards();
}

function animateShipPlacement(shipId) {
	state.animateShipId = shipId;
	window.setTimeout(() => {
		if (state.animateShipId !== shipId) return;
		state.animateShipId = null;
		renderBoards();
	}, 650);
}

function placeSelectedShip(row, col) {
	if (state.phase !== "setup") return;
	const definition = SHIP_DEFINITIONS.find((ship) => ship.id === state.selectedShip);
	if (!definition || state.playerShips.some((ship) => ship.id === definition.id)) return;
	const cells = calculatePlacement(row, col, definition.size);
	if (!isValidPlacement(cells)) {
		elements.footnoteText.textContent = "That ship does not fit there. Try another position or direction.";
		return;
	}
	state.playerShips.push({ ...definition, orientation: state.orientation, cells: cells.map(({ key }) => key), hits: new Set() });
	animateShipPlacement(definition.id);
	const nextShip = SHIP_DEFINITIONS.find((ship) => !state.playerShips.some((placed) => placed.id === ship.id));
	state.selectedShip = nextShip?.id ?? null;
	state.previewCells = [];
	state.previewValid = true;
	elements.footnoteText.textContent = nextShip ? `${nextShip.name} selected — place it on your waters.` : "All ships placed. Deploy when you're ready.";
	renderFleet();
	renderBoards();
	elements.startButton.disabled = state.playerShips.length !== SHIP_DEFINITIONS.length;
}

function randomizeFleet() {
	state.playerShips = [];
	for (const definition of SHIP_DEFINITIONS) {
		let cells;
		do {
			state.orientation = Math.random() < 0.5 ? "horizontal" : "vertical";
			const row = Math.floor(Math.random() * BOARD_SIZE);
			const col = Math.floor(Math.random() * BOARD_SIZE);
			cells = calculatePlacement(row, col, definition.size);
		} while (!isValidPlacement(cells));
		state.playerShips.push({ ...definition, orientation: state.orientation, cells: cells.map(({ key }) => key), hits: new Set() });
	}
	state.selectedShip = null;
	state.previewCells = [];
	state.previewValid = true;
	elements.directionIcon.textContent = state.orientation === "horizontal" ? "↔" : "↕";
	elements.directionName.textContent = state.orientation.toUpperCase();
	elements.footnoteText.textContent = "Fleet deployed at random. You can start the battle.";
	elements.startButton.disabled = false;
	renderFleet();
	renderBoards();
}

function clearFleet() {
	state.playerShips = [];
	state.orientation = "horizontal";
	state.selectedShip = SHIP_DEFINITIONS[0].id;
	state.previewCells = [];
	state.previewValid = true;
	state.drag = null;
	state.dragPreview = null;
	elements.directionIcon.textContent = "↔";
	elements.directionName.textContent = "HORIZONTAL";
	elements.startButton.disabled = true;
	elements.footnoteText.textContent = "Click to place · right-click to rotate · drag to move.";
	renderFleet();
	renderBoards();
}

function createEnemyFleet() {
	const fleet = [];
	for (const definition of SHIP_DEFINITIONS) {
		let cells;
		let orientation;
		do {
			orientation = Math.random() < 0.5 ? "horizontal" : "vertical";
			const row = Math.floor(Math.random() * BOARD_SIZE);
			const col = Math.floor(Math.random() * BOARD_SIZE);
			cells = Array.from({ length: definition.size }, (_, index) => {
				const nextRow = row + (orientation === "vertical" ? index : 0);
				const nextCol = col + (orientation === "horizontal" ? index : 0);
				return { row: nextRow, col: nextCol, key: cellKey(nextRow, nextCol) };
			});
		} while (cells.some(({ row, col, key }) => row >= BOARD_SIZE || col >= BOARD_SIZE || fleet.some((ship) => ship.cells.includes(key))));
		fleet.push({ ...definition, orientation, cells: cells.map(({ key }) => key), hits: new Set() });
	}
	return fleet;
}

async function deployOnlineFleet() {
	if (!onlineMode || state.playerShips.length !== SHIP_DEFINITIONS.length || onlineBusy) return;
	try {
		setOnlineBusy(true);
		const fleet = state.playerShips.map(({ id, orientation, cells }) => ({ id, orientation, cells }));
		const data = await fleetRequest("place_fleet", { payload: { fleet } }, { sync: false });
		syncOnlineGame(data.state, data.state.status === "battle" ? "Both fleets are in. Host takes first turn." : "Fleet deployed. Waiting for the other captain.");
		startOnlinePolling();
	} catch (error) {
		setOnlineStatus(error.message);
		elements.turnMessage.textContent = error.message;
	} finally {
		setOnlineBusy(false);
	}
}

async function makeOnlineMove(action, payload) {
	if (onlineBusy || !state.playerTurn) return;
	onlineBusy = true;
	state.abilityResolving = true;
	renderBoards();
	try {
		const data = await fleetRequest(action, { payload }, { sync: false });
		const result = data.results?.[0];
		const note = result?.hit ? `Direct hit${result.sunk ? ` — ${result.ship_id} sunk` : ""}.` : "Splash. Your move is done.";
		syncOnlineGame(data.state, note);
	} catch (error) {
		setOnlineStatus(error.message);
		await syncOnlineGameFromError(error);
	} finally {
		onlineBusy = false;
	}
}

async function launchOnlineAirstrike() {
	const targets = state.abilityTargets.map(({ row, col }) => ({ row, col }));
	if (targets.length !== 3 || onlineBusy) return;
	onlineBusy = true;
	state.abilityResolving = true;
	state.playerTurn = false;
	elements.turnMessage.textContent = "Carrier's birds are off the deck. Hang on.";
	renderBoards();
	try {
		const data = await fleetRequest("airstrike", { payload: { targets } }, { sync: false });
		for (let index = 0; index < (data.results ?? []).length; index += 1) {
			const target = targets[index];
			await animateAircraftTo(target.row, target.col);
			const result = data.results[index];
			elements.turnMessage.textContent = result.hit ? `Strike connected${result.sunk ? ` — ${result.ship_id} sunk` : ""}. Plane is heading home.` : "Strike hit water. Plane is heading home.";
			await wait(180);
		}
		syncOnlineGame(data.state, data.state.winner_id === onlineUserId ? "All enemy ships down. Nice." : "Airstrike done. Enemy turn.");
	} catch (error) {
		setOnlineStatus(error.message);
		await syncOnlineGameFromError(error);
	} finally {
		onlineBusy = false;
	}
}

async function launchOnlineTorpedo(row) {
	if (onlineBusy) return;
	onlineBusy = true;
	state.abilityResolving = true;
	state.playerTurn = false;
	state.activeAbility = null;
	elements.turnMessage.textContent = "Torpedo away. It has exactly one job.";
	renderBoards();
	try {
		await animateTorpedoSweep(row);
		const data = await fleetRequest("torpedo", { payload: { row } }, { sync: false });
		const result = data.results?.[0];
		if (result?.row !== undefined) showImpact(elements.enemyBoard, result.row, result.col, "torpedo-impact");
		syncOnlineGame(data.state, result?.hit ? "Torpedo tagged one ship cell. Enemy turn." : "Torpedo found only water. Enemy turn.");
	} catch (error) {
		setOnlineStatus(error.message);
		await syncOnlineGameFromError(error);
	} finally {
		onlineBusy = false;
	}
}

async function launchOnlineRecon(row, col) {
	if (onlineBusy) return;
	const top = Math.min(row, BOARD_SIZE - 2);
	const left = Math.min(col, BOARD_SIZE - 2);
	onlineBusy = true;
	state.abilityResolving = true;
	state.playerTurn = false;
	state.activeAbility = null;
	renderBoards();
	try {
		await animateHelicopterTo(top, left);
		const data = await fleetRequest("recon", { payload: { row, col } }, { sync: false });
		const found = Boolean(data.results?.[0]?.found);
		syncOnlineGame(data.state, found ? "Sub contact. One dot. That's all the intel you get." : "No sub in that patch. Helicopter is heading back.");
	} catch (error) {
		setOnlineStatus(error.message);
		await syncOnlineGameFromError(error);
	} finally {
		onlineBusy = false;
	}
}

async function syncOnlineGameFromError(error) {
	try {
		const data = await fleetRequest("state", {}, { sync: false });
		syncOnlineGame(data.state, error.message);
	} catch {
		state.abilityResolving = false;
		state.activeAbility = null;
		state.abilityTargets = [];
		elements.turnMessage.textContent = error.message;
		renderBoards();
	}
}

function startBattle() {
	if (onlineMode) {
		void deployOnlineFleet();
		return;
	}
	if (state.playerShips.length !== SHIP_DEFINITIONS.length) return;
	state.phase = "battle";
	state.playerTurn = true;
	state.airstrikeUsed = false;
	state.helicopterUsed = false;
	state.torpedoesUsed = 0;
	state.activeAbility = null;
	state.abilityTargets = [];
	state.abilityResolving = false;
	state.revealedEnemyCells = new Set();
	state.scannedCells = new Set();
	state.enemyShips = createEnemyFleet();
	elements.phaseLabel.textContent = "BATTLE IN PROGRESS";
	elements.stepLabel.innerHTML = "PHASE 02 <span>/ BATTLE</span>";
	elements.panelTitle.textContent = "Make your move";
	elements.panelCopy.textContent = "Fire, sweep a torpedo row, or use carrier support.";
	elements.placementTools.classList.add("is-hidden");
	elements.battleTools.classList.remove("is-hidden");
	elements.enemyCard.classList.remove("is-muted");
	elements.playerSubtitle.textContent = "YOUR FLEET";
	elements.enemySubtitle.textContent = "CLICK TO FIRE";
	elements.footnoteText.textContent = "A hit is marked red. A miss is marked with a pale ring.";
	updateNationUI();
	renderFleet();
	renderBoards();
}

function fireAt(row, col) {
	if (state.phase !== "battle" || !state.playerTurn) return;
	const key = cellKey(row, col);
	if (state.playerShots.has(key)) return;
	if (onlineMode && !state.activeAbility) {
		void makeOnlineMove("shot", { row, col });
		return;
	}
	if (state.activeAbility === "airstrike") {
		const existingIndex = state.abilityTargets.findIndex((target) => target.key === key);
		if (existingIndex >= 0) state.abilityTargets.splice(existingIndex, 1);
		else if (state.abilityTargets.length < 3) state.abilityTargets.push({ row, col, key });
		renderBoards();
		return;
	}
	if (state.activeAbility === "torpedo") {
		void performTorpedo(row);
		return;
	}
	if (state.activeAbility === "recon") {
		void performRecon(row, col);
		return;
	}
	state.playerTurn = false;
	state.playerShots.add(key);
	const target = getShipAt(state.enemyShips, key);
	if (target) {
		target.hits.add(key);
		state.hits += 1;
		const sunk = target.hits.size === target.size;
		elements.turnMessage.textContent = sunk ? `Enemy ${target.name.toLowerCase()} sunk!` : "Direct hit! Their turn…";
		if (state.enemyShips.every((ship) => ship.hits.size === ship.size)) {
			finishGame(true);
			return;
		}
	} else {
		state.misses += 1;
		elements.turnMessage.textContent = "Splash! Their turn…";
	}
	renderBoards();
	window.setTimeout(enemyTurn, 650);
}

function activateAbility(ability) {
	if (state.phase !== "battle" || !state.playerTurn || state.abilityResolving) return;
	if (state.activeAbility === ability) {
		cancelAbility();
		return;
	}
	state.activeAbility = ability;
	state.abilityTargets = [];
	elements.turnMessage.textContent = ability === "airstrike"
		? "Select three enemy positions for the carrier strike."
		: ability === "torpedo"
			? "Select a row. The submarine torpedo sweeps from left to right."
			: "Select a 2 × 2 area. Recon reveals any enemy submarine there.";
	renderBoards();
}

function cancelAbility() {
	if (state.abilityResolving) return;
	state.activeAbility = null;
	state.abilityTargets = [];
	elements.turnMessage.textContent = "Your turn — choose a target.";
	renderBoards();
}

function wait(duration) {
	return new Promise((resolve) => window.setTimeout(resolve, duration));
}

function cellCenter(board, row, col) {
	const cell = board.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
	if (!cell) return null;
	const rect = cell.getBoundingClientRect();
	return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function carrierLaunchPoint(assetSelector) {
	const carrierArt = elements.playerBoard.querySelector(`.ship-model-carrier ${assetSelector}`)
		?? elements.playerBoard.querySelector(".ship-model-carrier");
	const fallback = carrierArt ?? elements.playerBoard;
	const rect = fallback.getBoundingClientRect();
	return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function missionLayerPoint(point) {
	const rect = elements.missionLayer.getBoundingClientRect();
	return { x: point.x - rect.left, y: point.y - rect.top };
}

async function animateAircraftTo(row, col) {
	const nation = SHIP_ART[state.nation];
	const target = cellCenter(elements.enemyBoard, row, col);
	if (!target) return;
	const actor = document.createElement("img");
	actor.className = "mission-aircraft";
	actor.src = `assets/images/${encodeURIComponent(nation.aircraft)}`;
	actor.alt = "";
	actor.draggable = false;
	const startPoint = missionLayerPoint(carrierLaunchPoint(".carrier-aircraft"));
	const endPoint = missionLayerPoint(target);
	const start = { x: startPoint.x, y: startPoint.y };
	const finish = { x: endPoint.x, y: endPoint.y };
	const turn = {
		x: (start.x + finish.x) / 2,
		y: Math.min(start.y, finish.y) - Math.max(34, Math.abs(finish.x - start.x) * .12),
	};
	const actorPosition = ({ x, y }) => ({ left: x - 25, top: y - 15 });
	const heading = (from, to) => Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
	const flightFrames = (points) => points.map((point, index) => {
		const previous = points[Math.max(0, index - 1)];
		const next = points[Math.min(points.length - 1, index + 1)];
		const position = actorPosition(point);
		return {
			left: `${position.left}px`,
			top: `${position.top}px`,
			transform: `rotate(${heading(previous, next)}deg) scale(${index === 1 ? 1.05 : .92})`,
		};
	});
	const launch = actorPosition(start);
	actor.style.left = `${launch.left}px`;
	actor.style.top = `${launch.top}px`;
	elements.missionLayer.append(actor);
	const outbound = actor.animate(flightFrames([start, turn, finish]), {
		duration: 680,
		easing: "cubic-bezier(.35,.05,.25,1)",
		fill: "forwards",
	});
	try { await outbound.finished; } catch { /* animation was canceled */ }
	showImpact(elements.enemyBoard, row, col, "airstrike-impact");
	await wait(100);
	const inbound = actor.animate(flightFrames([finish, turn, start]), {
		duration: 680,
		easing: "cubic-bezier(.35,.05,.25,1)",
		fill: "forwards",
	});
	try { await inbound.finished; } catch { /* animation was canceled */ }
	actor.remove();
}

function showImpact(board, row, col, className) {
	const cell = board.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
	if (!cell) return;
	const impact = document.createElement("span");
	impact.className = className;
	cell.append(impact);
	window.setTimeout(() => impact.remove(), 650);
}

function resolvePlayerShot(key) {
	if (state.playerShots.has(key)) return null;
	state.playerShots.add(key);
	const target = getShipAt(state.enemyShips, key);
	if (target) {
		target.hits.add(key);
		state.hits += 1;
	} else {
		state.misses += 1;
	}
	return target;
}

function checkPlayerVictory() {
	if (!state.enemyShips.every((ship) => ship.hits.size === ship.size)) return false;
	finishGame(true);
	return true;
}

async function launchAirstrike() {
	if (state.phase !== "battle" || state.activeAbility !== "airstrike" || state.abilityTargets.length !== 3 || state.abilityResolving) return;
	if (onlineMode) {
		await launchOnlineAirstrike();
		return;
	}
	state.airstrikeUsed = true;
	state.abilityResolving = true;
	state.playerTurn = false;
	elements.turnMessage.textContent = "Carrier aircraft launched — strike in progress.";
	renderBoards();
	for (let index = 0; index < state.abilityTargets.length; index += 1) {
		const target = state.abilityTargets[index];
		await animateAircraftTo(target.row, target.col);
		const ship = resolvePlayerShot(target.key);
		renderBoards();
		if (checkPlayerVictory()) return;
		elements.turnMessage.textContent = ship ? `Air strike hit an enemy ${ship.name.toLowerCase()}!` : "Air strike splashed into open water.";
		await wait(250);
	}
	state.activeAbility = null;
	state.abilityTargets = [];
	state.abilityResolving = false;
	elements.turnMessage.textContent = "Strike complete. Enemy turn…";
	renderBoards();
	await wait(350);
	enemyTurn();
}

async function animateTorpedoSweep(row) {
	const boardRect = elements.enemyBoard.getBoundingClientRect();
	const cellRect = elements.enemyBoard.querySelector(`.cell[data-row="${row}"][data-col="0"]`).getBoundingClientRect();
	const layerRect = elements.missionLayer.getBoundingClientRect();
	const y = cellRect.top + cellRect.height / 2 - layerRect.top;
	const startLeft = boardRect.left - layerRect.left - 20;
	const endLeft = boardRect.right - layerRect.left + 12;
	const torpedo = document.createElement("span");
	torpedo.className = "torpedo-projectile";
	torpedo.style.left = `${startLeft}px`;
	torpedo.style.top = `${y}px`;
	elements.missionLayer.append(torpedo);
	const animation = torpedo.animate([
		{ left: `${startLeft}px`, opacity: 0, transform: "translateY(-50%) scale(.8)" },
		{ left: `${startLeft + 22}px`, opacity: 1, offset: .08, transform: "translateY(-50%) scale(1)" },
		{ left: `${endLeft}px`, opacity: 1, transform: "translateY(-50%) scale(1)" },
	], { duration: 1050, easing: "cubic-bezier(.15,.55,.3,1)", fill: "forwards" });
	try { await animation.finished; } catch { /* animation was canceled */ }
	torpedo.remove();
}

async function performTorpedo(row) {
	if (state.phase !== "battle" || state.activeAbility !== "torpedo" || state.abilityResolving || state.torpedoesUsed >= 2) return;
	if (onlineMode) {
		await launchOnlineTorpedo(row);
		return;
	}
	state.torpedoesUsed += 1;
	state.abilityResolving = true;
	state.playerTurn = false;
	state.activeAbility = null;
	elements.turnMessage.textContent = `Torpedo launched — sweeping row ${LETTERS[row]}.`;
	renderBoards();
	await animateTorpedoSweep(row);
	let impact = null;
	for (let col = 0; col < BOARD_SIZE; col += 1) {
		const key = cellKey(row, col);
		if (state.playerShots.has(key)) continue;
		if (getShipAt(state.enemyShips, key)) {
			impact = { row, col, key, hit: true };
			break;
		}
	}
	if (impact) {
		resolvePlayerShot(impact.key);
	} else {
		const missCol = Array.from({ length: BOARD_SIZE }, (_, index) => BOARD_SIZE - 1 - index)
			.find((col) => !state.playerShots.has(cellKey(row, col)));
		if (missCol === undefined) state.misses += 1;
		else {
			impact = { row, col: missCol, key: cellKey(row, missCol), hit: false };
			resolvePlayerShot(impact.key);
		}
	}
	if (impact) showImpact(elements.enemyBoard, impact.row, impact.col, "torpedo-impact");
	renderBoards();
	if (checkPlayerVictory()) return;
	elements.turnMessage.textContent = impact?.hit ? "Torpedo hit one enemy position. Enemy turn…" : "Torpedo crossed the row and missed. Enemy turn…";
	await wait(450);
	state.abilityResolving = false;
	enemyTurn();
}

async function animateHelicopterTo(row, col) {
	const helicopterArt = SHIP_ART[state.nation].helicopter;
	const target = cellCenter(elements.enemyBoard, row, col);
	if (!target) return;
	const actor = document.createElement("img");
	actor.className = "mission-helicopter";
	actor.src = `assets/images/${encodeURIComponent(helicopterArt)}`;
	actor.alt = "";
	actor.draggable = false;
	const startPoint = missionLayerPoint(carrierLaunchPoint(".carrier-helicopter"));
	const endPoint = missionLayerPoint(target);
	const startLeft = startPoint.x - 25;
	const startTop = startPoint.y - 17;
	const endLeft = endPoint.x - 25;
	const endTop = endPoint.y - 17;
	actor.style.left = `${startLeft}px`;
	actor.style.top = `${startTop}px`;
	elements.missionLayer.append(actor);
	const animation = actor.animate([
		{ left: `${startLeft}px`, top: `${startTop}px`, transform: "rotate(-7deg) scale(.8)" },
		{ left: `${(startLeft + endLeft) / 2}px`, top: `${(startTop + endTop) / 2 - 35}px`, transform: "rotate(5deg) scale(1)" },
		{ left: `${endLeft}px`, top: `${endTop}px`, transform: "rotate(0deg) scale(.9)" },
	], { duration: 700, easing: "ease-in-out", fill: "forwards" });
	try { await animation.finished; } catch { /* animation was canceled */ }
	actor.remove();
}

async function performRecon(row, col) {
	if (state.phase !== "battle" || state.activeAbility !== "recon" || state.abilityResolving) return;
	if (onlineMode) {
		await launchOnlineRecon(row, col);
		return;
	}
	const top = Math.min(row, BOARD_SIZE - 2);
	const left = Math.min(col, BOARD_SIZE - 2);
	const scanKeys = [cellKey(top, left), cellKey(top, left + 1), cellKey(top + 1, left), cellKey(top + 1, left + 1)];
	state.helicopterUsed = true;
	state.abilityResolving = true;
	state.playerTurn = false;
	state.activeAbility = null;
	for (const key of scanKeys) state.scannedCells.add(key);
	elements.turnMessage.textContent = `Helicopter recon scanning ${LETTERS[top]}${left + 1}–${LETTERS[top + 1]}${left + 2}…`;
	renderBoards();
	await animateHelicopterTo(top, left);
	const submarine = state.enemyShips.find((ship) => ship.id === "submarine");
	const contactKey = submarine?.cells.find((key) => scanKeys.includes(key) && !state.playerShots.has(key));
	const foundSubmarine = Boolean(submarine && submarine.hits.size < submarine.size && contactKey);
	if (foundSubmarine) state.revealedEnemyCells.add(contactKey);
	showImpact(elements.enemyBoard, top, left, "recon-impact");
	renderBoards();
	elements.turnMessage.textContent = foundSubmarine
		? "Submarine contact detected — one position marked. Enemy turn…"
		: "No enemy submarine in that 2 × 2 area. Enemy turn…";
	await wait(650);
	state.abilityResolving = false;
	enemyTurn();
}

function enemyTurn() {
	if (state.phase !== "battle") return;
	const available = [];
	for (let row = 0; row < BOARD_SIZE; row += 1) {
		for (let col = 0; col < BOARD_SIZE; col += 1) {
			const key = cellKey(row, col);
			if (!state.enemyShots.has(key)) available.push({ row, col, key });
		}
	}
	const targetCell = available[Math.floor(Math.random() * available.length)];
	state.enemyShots.add(targetCell.key);
	const targetShip = getShipAt(state.playerShips, targetCell.key);
	if (targetShip) {
		targetShip.hits.add(targetCell.key);
		elements.turnMessage.textContent = `Enemy hit your ${targetShip.name.toLowerCase()}! Your turn.`;
		if (state.playerShips.every((ship) => ship.hits.size === ship.size)) {
			renderBoards();
			finishGame(false);
			return;
		}
	} else {
		elements.turnMessage.textContent = "Enemy missed. Your turn — choose a target.";
	}
	state.playerTurn = true;
	renderBoards();
}

function finishGame(playerWon) {
	state.phase = "over";
	state.playerTurn = false;
	state.abilityResolving = false;
	state.activeAbility = null;
	state.abilityTargets = [];
	elements.phaseLabel.textContent = playerWon ? "VICTORY" : "DEFEAT";
	elements.panelTitle.textContent = playerWon ? "The seas are yours." : "Fleet lost.";
	elements.panelCopy.textContent = playerWon ? "You outmaneuvered the enemy fleet. Ready for another round?" : "The enemy has sunk your fleet. Regroup and try again.";
	elements.turnMessage.textContent = playerWon ? "Mission accomplished!" : "Battle over.";
	elements.enemySubtitle.textContent = playerWon ? "ENEMY FLEET DEFEATED" : "BATTLE COMPLETE";
	document.querySelector("#new-game-button").classList.add("is-primary");
	document.querySelector("#new-game-button").innerHTML = 'Play again <span aria-hidden="true">↻</span>';
	renderBoards();
}

function resetGame() {
	state.phase = "setup";
	state.orientation = "horizontal";
	state.selectedShip = SHIP_DEFINITIONS[0].id;
	state.playerShips = [];
	state.enemyShips = [];
	state.playerShots = new Set();
	state.enemyShots = new Set();
	state.playerTurn = true;
	state.hits = 0;
	state.misses = 0;
	state.previewCells = [];
	state.previewValid = true;
	state.drag = null;
	state.dragPreview = null;
	state.animateShipId = null;
	state.airstrikeUsed = false;
	state.helicopterUsed = false;
	state.torpedoesUsed = 0;
	state.activeAbility = null;
	state.abilityTargets = [];
	state.abilityResolving = false;
	state.revealedEnemyCells = new Set();
	state.scannedCells = new Set();
	elements.phaseLabel.textContent = "FLEET SETUP";
	elements.stepLabel.innerHTML = "PHASE 01 <span>/ SETUP</span>";
	elements.panelTitle.textContent = "Place your fleet";
	elements.panelCopy.textContent = "Choose a navy, then place your units.";
	elements.placementTools.classList.remove("is-hidden");
	elements.battleTools.classList.add("is-hidden");
	elements.enemyCard.classList.add("is-muted");
	elements.startButton.disabled = true;
	elements.playerSubtitle.textContent = "PLACE YOUR FLEET";
	elements.enemySubtitle.textContent = "AWAITING DEPLOYMENT";
	elements.footnoteText.textContent = "Click to place · right-click to rotate · drag to move.";
	elements.directionIcon.textContent = "↔";
	elements.directionName.textContent = "HORIZONTAL";
	const newGameButton = document.querySelector("#new-game-button");
	newGameButton.classList.remove("is-primary");
	newGameButton.innerHTML = 'New game <span aria-hidden="true">↻</span>';
	elements.turnMessage.textContent = "Your turn — choose a target.";
	updateNationUI();
	renderFleet();
	renderBoards();
}

for (const option of document.querySelectorAll(".nation-option")) {
	option.addEventListener("click", () => {
		if (state.phase !== "setup") return;
		state.nation = option.dataset.nation;
		updateNationUI();
		renderFleet();
		renderBoards();
	});
}

elements.directionButton.addEventListener("click", () => {
	toggleOrientation();
	clearPreview();
});
elements.randomButton.addEventListener("click", randomizeFleet);
elements.clearButton.addEventListener("click", clearFleet);
elements.startButton.addEventListener("click", startBattle);
elements.createRoomButton.addEventListener("click", () => void createOnlineRoom());
elements.joinRoomButton.addEventListener("click", () => void joinOnlineRoom());
elements.soloModeButton.addEventListener("click", startSoloMode);
elements.switchModeButton.addEventListener("click", backToRoomLobby);
elements.copyRoomCodeButton.addEventListener("click", async () => {
	try {
		await navigator.clipboard.writeText(elements.roomCodeValue.textContent);
		setOnlineStatus("Room code copied. Go summon a second captain.");
	} catch {
		elements.roomCodeInput.select();
		document.execCommand("copy");
		setOnlineStatus("Room code copied. Clipboard did the bare minimum.");
	}
});
elements.airstrikeButton.addEventListener("click", () => activateAbility("airstrike"));
elements.torpedoButton.addEventListener("click", () => activateAbility("torpedo"));
elements.reconButton.addEventListener("click", () => activateAbility("recon"));
elements.abilityConfirmButton.addEventListener("click", () => void launchAirstrike());
elements.abilityCancelButton.addEventListener("click", cancelAbility);
document.querySelector("#new-game-button").addEventListener("click", () => {
	if (onlineMode) backToRoomLobby();
	else resetGame();
});
document.addEventListener("pointermove", moveDraggedShip);
document.addEventListener("pointerup", finishShipDrag);
document.addEventListener("pointercancel", finishShipDrag);
document.addEventListener("keydown", (event) => {
	if (event.key.toLowerCase() === "r" && state.phase === "setup") elements.directionButton.click();
});

makeBoard(elements.playerBoard, "player");
makeBoard(elements.enemyBoard, "enemy");
initMultiplayerLobby();
updateNationUI();
renderFleet();
renderBoards();
