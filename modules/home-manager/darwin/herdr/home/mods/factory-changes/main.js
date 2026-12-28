// Changes: the shown agent's repository. Its changes (local, against main, or its PR) with diffs and line
// comments that go back to the agent, its history as a lane graph, and a guide through the changes.
// The same mod draws its popup menus (props.menu), and the center of the window: its tab strip and the
// file or diff on show (props.part: tabs, center).
import { View } from 'gpui-kit'
import { props } from 'herdr'
import { Git } from './git.js'
import { Menu } from './menu.js'
import { Center, Tabs } from './center.js'

export default class FactoryChanges extends View {
  init(_props, cx) {
    const p = props() ?? {}
    this.part = p.menu ? new Menu(cx, p) : p.part === 'center' ? new Center(cx) : p.part === 'tabs' ? new Tabs(cx) : new Git(cx)
  }

  render(cx) { return this.part.render(cx) }

  async close() { this.part.close?.() }
}
