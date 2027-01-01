import { GameRegistry } from '../game';
import { categoriesGame, createCategoriesGame } from './categories';
import { drawGame } from './draw';
import { geoGuessGame } from './geoguess';
import { mostLikelyGame, createMostLikelyGame } from './mostlikely';
import { musicQuizGame } from './musicquiz';
import { getMusicQuizCatalog, initMusicQuizCatalog } from './musicquizCatalog';
import { priceGuessGame } from './priceguess';
import { quizGame, createQuizGame } from './quiz';
import { rouletteGame } from './roulette';
import { tankGame } from './tankgame';
import { ticTacToeGame } from './tictactoe';
import { wikiraceGame } from './wikirace';

export function createGameRegistry(privateMode = true): GameRegistry {
  const registry = new GameRegistry();
  registry.register(drawGame);
  registry.register(privateMode ? mostLikelyGame : createMostLikelyGame(async () => []));
  registry.register(privateMode ? categoriesGame : createCategoriesGame(async () => []));
  registry.register(rouletteGame);
  if (privateMode) registry.register(musicQuizGame);
  registry.register(tankGame);
  registry.register(wikiraceGame);
  registry.register(geoGuessGame);
  if (privateMode) registry.register(priceGuessGame);
  registry.register(privateMode ? quizGame : createQuizGame(async () => []));
  registry.register(ticTacToeGame);
  return registry;
}

export async function initGames(privateMode = true): Promise<void> {
  if (privateMode) await initMusicQuizCatalog();
}

export function handleGameApi(req: Request, url: URL): Response | null {
  if (url.pathname === '/api/musicquiz/songs' && req.method === 'GET') {
    return Response.json({ songs: getMusicQuizCatalog() });
  }
  return null;
}
