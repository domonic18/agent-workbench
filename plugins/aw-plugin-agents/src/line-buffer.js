export function createLineBuffer(onLine) {
  let buffer = "";
  function emit(line) {
    const value = line.replace(/\r$/, "");
    if (value.trim().length > 0) onLine(value);
  }
  return {
    push(chunk) {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        emit(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
      }
    },
    flush() {
      if (buffer.length > 0) emit(buffer);
      buffer = "";
    },
  };
}
