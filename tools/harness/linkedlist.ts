// `lib/internal/linkedlist.js` — the intrusive circular doubly-linked list
// Node's timer lists were once built on, kept as an internal module that
// `test-timers-linked-list.js` still exercises. Every node is a plain object
// carrying `_idleNext` / `_idlePrev`; a list head is a node that points at
// itself when empty.

function __llInit(list: any): any {
  list._idleNext = list;
  list._idlePrev = list;
  return list;
}

// The first item of the list, or `null` when it is empty.
function __llPeek(list: any): any {
  if (list._idlePrev === list) return null;
  return list._idlePrev;
}

// Unlink an item. Removing an item twice is harmless.
function __llRemove(item: any): void {
  if (item._idleNext) {
    item._idleNext._idlePrev = item._idlePrev;
  }
  if (item._idlePrev) {
    item._idlePrev._idleNext = item._idleNext;
  }
  item._idleNext = null;
  item._idlePrev = null;
}

// Move an item to the end of the list (removing it first if it is linked).
function __llAppend(list: any, item: any): void {
  if (item._idleNext || item._idlePrev) {
    __llRemove(item);
  }
  item._idleNext = list._idleNext;
  item._idlePrev = list;
  list._idleNext._idlePrev = item;
  list._idleNext = item;
}

function __llIsEmpty(list: any): boolean {
  return list._idleNext === list;
}

const __node_internal_linkedlist: any = {
  init: __llInit,
  peek: __llPeek,
  remove: __llRemove,
  append: __llAppend,
  isEmpty: __llIsEmpty,
};
