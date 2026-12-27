/**
 * Renumbers a group's links 0..n-1. When the order changed, every link of the
 * group gets the same order clock, so a sync merge takes the whole group's order
 * from one side instead of interleaving two reorders.
 */
export function assignGroupOrder(groupLinks, now = Date.now()) {
  const changed = groupLinks.some((link, index) => link.order !== index);
  groupLinks.forEach((link, index) => {
    link.order = index;
    if (changed) link.orderUpdatedAt = now;
  });
}

export const orderingMethods = {
  getLinksForGroup(groupName) {
    return this.links.filter((l) => l.parent === groupName).sort((a, b) => a.order - b.order);
  },

  normalizeGroupOrders(...groupNames) {
    const now = Date.now();
    [...new Set(groupNames.filter(Boolean))].forEach((groupName) => {
      assignGroupOrder(this.getLinksForGroup(groupName), now);
    });
  },

  reorderLink(draggedId, targetId, targetGroup) {
    const dragged = this.links.find((l) => l._id === draggedId);
    const target = this.links.find((l) => l._id === targetId);
    if (!dragged || !target) return;
    const sourceGroup = dragged.parent;

    const newParent = targetGroup || target.parent;
    if (newParent !== dragged.parent) {
      // Moving across groups must bump updatedAt so LWW sync keeps the move,
      // including when the target group only comes from the target link.
      dragged.updatedAt = Date.now();
    }
    const sameGroup = dragged.parent === newParent;
    dragged.parent = newParent;

    const groupLinks = this.getLinksForGroup(dragged.parent);
    const draggedIdx = groupLinks.indexOf(dragged);
    const targetIdx = groupLinks.indexOf(target);
    const filtered = groupLinks.filter((l) => l._id !== draggedId);
    const filteredTargetIdx = filtered.findIndex((l) => l._id === targetId);

    if (filteredTargetIdx !== -1) {
      // Same group, moving down: the target shifts one slot up once the
      // dragged link is removed, so insert after it to land on its slot
      // (inserting at the filtered index would leave an adjacent drop a
      // no-op). Moving up (or across groups) inserts before the target.
      const insertAt =
        sameGroup && draggedIdx !== -1 && targetIdx !== -1 && draggedIdx < targetIdx
          ? filteredTargetIdx + 1
          : filteredTargetIdx;
      filtered.splice(insertAt, 0, dragged);
    } else {
      filtered.push(dragged);
    }

    assignGroupOrder(filtered);
    this.normalizeGroupOrders(sourceGroup, dragged.parent);

    this.saveData();
    this.onRender();
  },

  /** Keyboard reordering: moves a link one slot within its group. */
  moveLink(linkId, delta) {
    const link = this.links.find((item) => item._id === linkId);
    if (!link) return false;
    const siblings = this.getLinksForGroup(link.parent);
    const index = siblings.indexOf(link);
    const next = index + delta;
    if (index === -1 || next < 0 || next >= siblings.length) return false;

    siblings.splice(index, 1);
    siblings.splice(next, 0, link);
    assignGroupOrder(siblings);
    this.saveData();
    this.onRender();
    return true;
  },

  /** Keyboard reordering: moves a group tab (or pinned group) one slot. */
  moveGroup(groupName, delta) {
    const pinned = this.groups.pinned || [];
    if (pinned.includes(groupName)) {
      const index = pinned.indexOf(groupName);
      const next = index + delta;
      if (next < 0 || next >= pinned.length) return false;
      [pinned[index], pinned[next]] = [pinned[next], pinned[index]];
    } else {
      const visible = this.groups.list.filter((name) => !pinned.includes(name));
      const index = visible.indexOf(groupName);
      const next = index + delta;
      if (index === -1 || next < 0 || next >= visible.length) return false;
      const from = this.groups.list.indexOf(groupName);
      const to = this.groups.list.indexOf(visible[next]);
      [this.groups.list[from], this.groups.list[to]] = [
        this.groups.list[to],
        this.groups.list[from]
      ];
      this.stampGroupOrder();
    }
    this.saveData();
    this.onRender();
    return true;
  },

  reorderGroup(draggedName, targetName) {
    const draggedIdx = this.groups.list.indexOf(draggedName);
    const targetIdx = this.groups.list.indexOf(targetName);
    if (draggedIdx === -1 || targetIdx === -1) return;

    this.groups.list.splice(draggedIdx, 1);
    this.groups.list.splice(targetIdx, 0, draggedName);
    this.stampGroupOrder();

    this.saveData();
    this.onRender();
  },

  reorderPinnedGroup(draggedName, targetName) {
    const draggedIdx = this.groups.pinned.indexOf(draggedName);
    const targetIdx = this.groups.pinned.indexOf(targetName);
    if (draggedIdx === -1 || targetIdx === -1) return;

    this.groups.pinned.splice(draggedIdx, 1);
    this.groups.pinned.splice(targetIdx, 0, draggedName);

    this.saveData();
    this.onRender();
  }
};
