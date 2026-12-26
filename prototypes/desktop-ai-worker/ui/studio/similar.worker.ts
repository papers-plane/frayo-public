import { similarKeys } from "./classification";
self.onmessage = event => self.postMessage(similarKeys(event.data));
