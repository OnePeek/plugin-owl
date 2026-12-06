// The modes for a test, saved the way the commands save them.
import { changeState, type State } from "../../src/state/store.js";

export const writeState = (file: string, state: State): void => changeState(file, (s) => void Object.assign(s, state));
