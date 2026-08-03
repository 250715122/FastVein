/**
 * 当前图上节点位置的非响应式镜像(GraphPanel 每次位置变化时写入)。
 * 「保存当前视图」从这里读快照,避免把高频拖拽位置塞进 zustand 引发重渲染。
 */
export const graphPositions: { current: Record<string, [number, number]> } = { current: {} };
