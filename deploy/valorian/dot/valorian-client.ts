// Cliente do Valorian para a DOT (Node 22+, sem dependências).
// Copie este arquivo para src/integrations/valorian.ts no repositório da DOT.
//
// Configuração: o endereço do Valorian (ex.: https://valorian.seudominio.com.br)
// e um token de acesso pessoal criado no Valorian em Settings → Personal access
// tokens, com permissão de leitura e escrita para o grafo.
//
// O token já aponta para um único grafo; graphId() descobre qual é.

export type BlockTree = { title: string; uuid?: string; children?: BlockTree[] };
export type TaskStatus = "todo" | "doing" | "in-review" | "done" | "canceled" | "backlog";
export type TaskPriority = "urgent" | "high" | "medium" | "low";

export class ValorianError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, path: string) {
    super(`Valorian respondeu ${status} em ${path}`);
    this.status = status;
    this.body = body;
  }
}

export class Valorian {
  private graph?: string;
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(baseUrl: string, token: string) {
    if (!/^https?:\/\//.test(baseUrl)) throw new Error("endereço do Valorian precisa começar com http(s)://");
    if (!token.startsWith("logseq_pat_")) throw new Error("token do Valorian inválido");
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new ValorianError(res.status, data, path);
    return data as T;
  }

  /** O grafo que o token pode usar. */
  async graphId(): Promise<string> {
    if (this.graph) return this.graph;
    const { graphs } = await this.call<{ graphs: { "graph-id": string; "graph-e2ee?": boolean }[] }>("GET", "/graphs");
    const usable = graphs.filter((g) => !g["graph-e2ee?"]);
    if (usable.length !== 1) throw new Error(`o token enxerga ${usable.length} grafos sem criptografia; esperado 1`);
    this.graph = usable[0]["graph-id"];
    return this.graph;
  }

  private async g(path: string) {
    return `/graphs/${encodeURIComponent(await this.graphId())}${path}`;
  }

  /** Acrescenta blocos ao diário de hoje (cria a página do dia se faltar). */
  async captureToToday(blocks: BlockTree[]) {
    return this.call<{ "page-id": string; blocks: BlockTree[] }>("POST", await this.g("/capture"), { blocks });
  }

  /** Cria uma tarefa (no diário de hoje, ou na página indicada). */
  async createTask(task: { title: string; status?: TaskStatus; priority?: TaskPriority; scheduled?: Date; deadline?: Date; pageId?: string }) {
    return this.call<{ uuid: string }>("POST", await this.g("/tasks"), {
      title: task.title,
      ...(task.status && { status: task.status }),
      ...(task.priority && { priority: task.priority }),
      ...(task.scheduled && { scheduled: task.scheduled.getTime() }),
      ...(task.deadline && { deadline: task.deadline.getTime() }),
      ...(task.pageId && { "page-id": task.pageId }),
    });
  }

  /** Pesquisa páginas e blocos. */
  async search(q: string, limit = 10) {
    const params = new URLSearchParams({ q, limit: String(limit) });
    return this.call<{ results: { uuid: string; kind: string; title: string; "page-id"?: string }[] }>(
      "GET",
      await this.g(`/search?${params}`),
    );
  }

  /** Lista tarefas, opcionalmente por status. */
  async listTasks(status?: TaskStatus) {
    const params = new URLSearchParams(status ? { status } : {});
    return this.call<{ tasks: { uuid: string; title: string }[]; "next-cursor"?: string }>("GET", await this.g(`/tasks?${params}`));
  }

  /** Cria uma página e, se houver, acrescenta blocos a ela. */
  async createPage(title: string, blocks: BlockTree[] = []) {
    const page = await this.call<{ uuid: string }>("POST", await this.g("/pages"), { title });
    if (blocks.length) {
      await this.call("POST", await this.g("/block-trees"), { "target-id": page.uuid, position: "append", blocks });
    }
    return page;
  }
}
