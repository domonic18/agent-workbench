import {
  conversationProblems,
  transcriptKey,
  transcriptProblems,
  workspaceProblems,
} from "./store-records.js";

function assertProblems(record, problems, label) {
  if (problems.length > 0) throw new Error(`${label}不合法：${problems.join("; ")}`);
  return record;
}

function all(table) {
  const values = [];
  for (const key of table.keys()) {
    const value = table.get(key);
    if (value !== undefined) values.push(value);
  }
  return values;
}

export function createAgentsStore({ workspaces, conversations, transcript }) {
  function listWorkspaces() {
    return all(workspaces);
  }

  function getWorkspace(id) {
    return workspaces.get(id);
  }

  function findWorkspaceByPath(path) {
    return all(workspaces).find((record) => record.path === path);
  }

  async function putWorkspace(record) {
    assertProblems(record, workspaceProblems(record), "工作区记录");
    await workspaces.put(record.id, record);
  }

  async function removeWorkspace(id) {
    await workspaces.delete(id);
  }

  function listConversations() {
    return all(conversations);
  }

  function getConversation(id) {
    return conversations.get(id);
  }

  async function putConversation(record) {
    assertProblems(record, conversationProblems(record), "对话记录");
    await conversations.put(record.id, record);
  }

  async function removeConversation(id) {
    await conversations.delete(id);
  }

  function listEvents(conversationId) {
    return all(transcript)
      .filter((record) => record.conversationId === conversationId)
      .sort((a, b) => a.seq - b.seq);
  }

  async function appendEvent(record) {
    assertProblems(record, transcriptProblems(record), "事件记录");
    await transcript.put(transcriptKey(record.conversationId, record.seq), record);
  }

  async function removeEvents(conversationId) {
    const keys = [];
    for (const key of transcript.keys()) {
      const record = transcript.get(key);
      if (record?.conversationId === conversationId) keys.push(key);
    }
    if (keys.length > 0) await transcript.deleteMany(keys);
  }

  function nextSeq(conversationId) {
    let max = 0;
    for (const record of all(transcript)) {
      if (record.conversationId === conversationId && record.seq > max) max = record.seq;
    }
    return max + 1;
  }

  return {
    listWorkspaces,
    getWorkspace,
    findWorkspaceByPath,
    putWorkspace,
    removeWorkspace,
    listConversations,
    getConversation,
    putConversation,
    removeConversation,
    listEvents,
    appendEvent,
    removeEvents,
    nextSeq,
  };
}
