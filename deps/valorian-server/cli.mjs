// Account management: node cli.mjs <create-user|set-password|delete-user|list> [email]
import readline from "node:readline";
import { AuthStore } from "./auth.mjs";
import { loadConfig } from "./server.mjs";

function ask(question, hidden) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    rl._writeToOutput = (s) => {
      if (s.includes(question)) rl.output.write(s);
    };
  }
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    }),
  );
}

async function newPassword() {
  if (process.env.VALORIAN_PASSWORD) return process.env.VALORIAN_PASSWORD;
  const first = await ask("Senha (mínimo 10 caracteres): ", true);
  const second = await ask("Repita a senha: ", true);
  if (first !== second) throw new Error("As senhas não conferem.");
  return first;
}

async function main() {
  const [command, emailArg] = process.argv.slice(2);
  const store = new AuthStore(loadConfig().dataDir);
  const email = () => emailArg || ask("E-mail: ");
  switch (command) {
    case "create-user": {
      const user = store.createUser({ email: await email(), password: await newPassword() });
      console.log(`Conta criada: ${user.email}`);
      break;
    }
    case "set-password": {
      const who = await email();
      store.setPassword(who, await newPassword());
      console.log(`Senha trocada para ${who}. As sessões abertas foram encerradas.`);
      break;
    }
    case "delete-user": {
      const who = await email();
      store.deleteUser(who);
      console.log(`Conta apagada: ${who}. As notas no servidor continuam guardadas.`);
      break;
    }
    case "list":
      for (const u of Object.values(store.users())) console.log(`${u.email}\tcriada em ${u.createdAt}`);
      break;
    default:
      console.log("Uso: node cli.mjs <create-user|set-password|delete-user|list> [email]");
      process.exit(command ? 1 : 0);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
