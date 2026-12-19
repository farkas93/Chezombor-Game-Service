// src/types/index.ts

export type GameType = 'chess' | 'go' | '2048' | 'catan';
export type PlayerType = 'human' | 'ai';
export type GameMode = 'pvp' | 'pvai' | 'local';

export interface Player {
  id: string;
  name: string;
  type: PlayerType;
  elo?: number;
}

export interface GameSession {
  id: string;
  gameType: GameType;
  mode: GameMode;
  players: Player[];
  state: any;
  createdAt: Date;
}

export interface ChessState {
  fen: string;
  pgn: string;
  currentTurn: 'white' | 'black';
  moveHistory: any[];
  checkmate: boolean;
  check: boolean;
  stalemate: boolean;
  draw: boolean;
  winner: string | null;
}

// ADDED: Chess move type
export interface ChessMove {
  from: string;
  to: string;
  promotion?: string;
}

// ADDED: Go move type
export interface GoMove {
  row: number;
  col: number;
  color: 'black' | 'white';
  pass?: boolean;
}

// ADDED: 2048 move type
export interface Move2048 {
  direction: 'up' | 'down' | 'left' | 'right';
}

// ADDED: Union type for all moves
export type GameMove = ChessMove | GoMove | Move2048;

export interface EloRating {
  playerId: string;
  playerName: string;
  gameType: 'chess' | 'go';
  rating: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface HighScore {
  playerId: string;
  playerName: string;
  playerType: PlayerType;
  score: number;
  date: Date;
}

export interface WSMessage {
  type: 'register' | 'create_game' | 'join_game' | 'move' | 'game_update' | 'game_end' | 'find_match' | 'cancel_match' | 'registered' | 'game_created' | 'game_start' | 'waiting_for_opponent' | 'match_cancelled';
  payload: any;
}

// ===== Catan (Settlers of Catan) =====

export type CatanResource = 'brick' | 'lumber' | 'wool' | 'grain' | 'ore';
export type CatanTerrain = 'forest' | 'pasture' | 'fields' | 'hills' | 'mountains' | 'desert';
export type CatanDevCard = 'knight' | 'monopoly' | 'roadBuilding' | 'yearOfPlenty' | 'victoryPoint';

export type CatanResources = Record<CatanResource, number>;

export interface CatanHex {
  q: number;
  r: number;
  terrain: CatanTerrain;
  token: number | null; // null for desert
}

export interface CatanPort {
  id: number;
  kind: 'generic' | 'resource';
  resource: CatanResource | null; // null for generic
  edge: string;                   // coastal edge key
  vertices: [string, string];     // the two coastal intersections it serves
}

export interface CatanPlayerState {
  seat: number;
  resources: CatanResources;
  roads: string[];        // edge keys
  settlements: string[];  // vertex keys
  cities: string[];       // vertex keys
  knightsPlayed: number;
  devCards: CatanDevCard[]; // hidden hand
}

export interface CatanSetupState {
  order: number[];           // snake order of seats
  step: number;              // index into order
  stepKind: 'settlement' | 'road';
  lastVertex: string | null; // settlement just placed; setup roads must touch it
}

export interface CatanEvent {
  turn: number;
  type: string;
  seat: number | null;
  text: string;
}

export type CatanPhase = 'setup' | 'action' | 'ended';

export interface CatanState {
  seed: number;
  rng: number;                  // current mulberry32 state (serialized for reproducibility)
  turn: number;                 // incremented on end_turn
  hexes: CatanHex[];
  ports: CatanPort[];
  supply: CatanResources;
  deck: CatanDevCard[];
  deckDiscard: CatanDevCard[];
  players: CatanPlayerState[];
  currentPlayer: number;        // seat
  phase: CatanPhase;
  setup: CatanSetupState | null;
  dice: { last: [number, number] | null; total: number | null };
  hasRolled: boolean;
  pendingDiscard: number | null; // cards the current player must discard (after a 7)
  pendingRobberMove: boolean;
  robberHex: number;             // index into hexes
  devCardPlayedThisTurn: boolean;
  boughtDevCardThisTurn: boolean;
  longestRoad: { holder: number | null; length: number };
  largestArmy: { holder: number | null; size: number };
  events: CatanEvent[];
  ended: boolean;
  winner: number | null;         // seat
}

export type CatanAction =
  | { type: 'place_settlement'; vertex: string }
  | { type: 'place_road'; edge: string }
  | { type: 'roll' }
  | { type: 'end_turn' }
  | { type: 'build_road'; edge: string }
  | { type: 'build_settlement'; vertex: string }
  | { type: 'build_city'; vertex: string }
  | { type: 'buy_dev_card' }
  | { type: 'play_knight' }
  | { type: 'play_monopoly'; resource: CatanResource }
  | { type: 'play_road_building'; edges: [string, string] }
  | { type: 'play_year_of_plenty'; choices: [CatanResource, CatanResource] }
  | { type: 'move_robber'; toHex: number; stealFrom?: number }
  | { type: 'discard_resources'; counts: Partial<CatanResources> }
  | { type: 'trade_bank'; give: CatanResource; giveAmount: number; receive: CatanResource };