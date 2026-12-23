import { parentPort, workerData } from 'node:worker_threads';
import { readProfile, type ProfileReadRequest } from './browserProfileReader';

parentPort!.postMessage(readProfile(workerData as ProfileReadRequest));
