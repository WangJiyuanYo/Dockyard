import { evaluate, type Pattern } from './matches'

self.onmessage = (event: MessageEvent<Pattern>) => self.postMessage(evaluate(event.data))
