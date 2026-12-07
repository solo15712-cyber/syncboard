import * as Y from 'yjs';
import { applyBase64Update, createSeededDoc, encodeDocState, BoardItem } from './crdt.helpers';

describe('SyncBoard Yjs CRDT Convergence', () => {
  it('merges concurrent offline edits deterministically with zero conflicts', () => {
    const serverDoc = createSeededDoc('architecture');
    const initialB64 = encodeDocState(serverDoc);

    const clientA = new Y.Doc();
    const clientB = new Y.Doc();
    applyBase64Update(clientA, initialB64);
    applyBase64Update(clientB, initialB64);

    // Both clients go offline and add distinct items simultaneously
    clientA.getMap<BoardItem>('items').set('offline-a', {
      id: 'offline-a',
      kind: 'sticky',
      title: 'Added Offline by A',
      body: 'Local queue',
      x: 50,
      y: 400,
      color: '#6366f1',
      updatedBy: 'Alice',
    });

    clientB.getMap<BoardItem>('items').set('offline-b', {
      id: 'offline-b',
      kind: 'sticky',
      title: 'Added Offline by B',
      body: 'Local queue',
      x: 300,
      y: 400,
      color: '#10b981',
      updatedBy: 'Bob',
    });

    // Reconnect and exchange updates in opposite orders
    const updateA = encodeDocState(clientA);
    const updateB = encodeDocState(clientB);

    applyBase64Update(clientA, updateB);
    applyBase64Update(clientB, updateA);

    const keysA = Array.from(clientA.getMap('items').keys()).sort();
    const keysB = Array.from(clientB.getMap('items').keys()).sort();

    expect(keysA).toEqual(keysB);
    expect(keysA).toContain('offline-a');
    expect(keysA).toContain('offline-b');
  });
});
