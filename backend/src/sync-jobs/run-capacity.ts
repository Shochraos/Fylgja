import { poolConnections } from '../storage/sql-options';

const connectionsPerRun = 3;
const connectionsKeptForRequests = 4;

export const maxConcurrentRuns = Math.floor((poolConnections - connectionsKeptForRequests) / connectionsPerRun);
