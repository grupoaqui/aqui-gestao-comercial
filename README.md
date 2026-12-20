# Aqui Resultado Comercial

Sistema de metas, obrigações e PDCA para equipes de vendas, com três painéis:
administrador do sistema (empresas e licenças), empresa (retaguarda) e vendedor.

Não tem dependências para instalar: é um servidor Node.js (versão 22.13 ou mais nova) com banco SQLite embutido.
Todos os dados ficam em **um único arquivo** (`app.db`, dentro da pasta de dados).

## 1. Testar no seu computador

1. Instale o Node.js 22 ou mais novo (https://nodejs.org).
2. Abra um terminal nesta pasta e rode:

   ```
   MASTER_PASSWORD=escolha-uma-senha npm start
   ```
   (No Windows PowerShell: `$env:MASTER_PASSWORD="escolha-uma-senha"; npm start`)
3. Abra http://localhost:3000 e entre em **Painel do administrador** com `grupoaqui.adm@gmail.com` e a senha escolhida.
4. Para ver tudo preenchido com dados de exemplo: `SEED_DEMO=1 MASTER_PASSWORD=... npm start`
   (cria a Empresa Demo: admin@empresa.com e vendedores ana/bruno/carla@empresa.com, senha `demo1234`).

## 2. Publicar na internet

O sistema precisa de um servidor com **disco que não se apaga** (é onde fica o `app.db`). Qualquer opção abaixo serve.

### Opção A: Render (a mais simples)
1. Crie uma conta em render.com e suba esta pasta para um repositório no GitHub (privado).
2. No Render: **New > Blueprint**, escolha o repositório. Ele lê o `render.yaml`.
3. Informe a senha do administrador quando pedir (`MASTER_PASSWORD`) e confirme.
4. Em poucos minutos o endereço `https://aqui-resultado-comercial.onrender.com` estará no ar.
   Para usar seu próprio domínio: **Settings > Custom Domains**.
Plano `starter` (cerca de US$ 7/mês) inclui o disco de 1 GB.

### Opção B: Railway, Fly.io ou outro serviço com Docker
Use o `Dockerfile` desta pasta. Crie um volume persistente montado em `/data` e defina as variáveis abaixo.

### Opção C: Servidor próprio (VPS Ubuntu)
```
git clone <seu-repositorio> app && cd app
docker build -t aqui .
docker run -d --restart=always -p 3000:3000 -v /srv/aqui-dados:/data \
  -e MASTER_PASSWORD='sua-senha' aqui
```
Coloque na frente um proxy com HTTPS (Caddy ou Nginx). Com Caddy, basta: `seudominio.com.br { reverse_proxy localhost:3000 }`.

## 3. Variáveis de configuração

| Variável | Para que serve | Padrão |
|---|---|---|
| `MASTER_PASSWORD` | Senha do administrador do sistema, usada **só na primeira vez** (quando o banco está vazio). Mínimo de 6 caracteres. Se não definir, o sistema gera uma senha e mostra nos logs de inicialização. | gerada |
| `MASTER_EMAIL` | E-mail do administrador do sistema | grupoaqui.adm@gmail.com |
| `DATA_DIR` | Pasta onde fica o banco de dados (precisa ser persistente) | `./data` |
| `PORT` | Porta do servidor | 3000 |
| `CONTATO_EMAIL` | Contato de renovação mostrado às empresas (editável depois no painel) | rogerio.recife@alterdata.com.br |
| `SEED_DEMO` | `1` cria uma empresa de demonstração se o banco estiver vazio | desligado |
| `TZ` | Fuso horário usado nas datas de licença | America/Recife |

Use sempre **HTTPS** em produção (Render e Caddy já fazem isso). O cookie de login só é marcado como seguro quando a conexão é HTTPS.

## 4. Primeiro uso

1. Entre como administrador do sistema e cadastre a empresa (nome, e-mail e senha do administrador da empresa, validade da licença).
2. O administrador da empresa entra no **Painel da empresa**, cadastra vendedores (cada um com e-mail e senha), metas, obrigações e avisos.
3. Os vendedores entram em **Painel do vendedor** com o e-mail e a senha que o administrador definiu.
4. Quem esquecer a senha pede ao administrador (vendedor ao admin da empresa; admin da empresa ao administrador do sistema).

## 5. Backup (importante)

- No Painel do administrador, o endereço `/api/m/backup` (abra logado como administrador do sistema) baixa uma cópia completa do banco.
- Ou copie o arquivo `app.db` da pasta de dados. Faça isso ao menos uma vez por semana e guarde fora do servidor.
- Para restaurar: pare o sistema, troque o `app.db` pelo backup e inicie de novo.

## 6. Segurança e regras do sistema

- Senhas guardadas com criptografia (scrypt); nunca aparecem em tela ou no banco em texto.
- Cada vendedor só recebe do servidor os próprios dados; só o administrador da empresa vê a equipe toda.
- Licença vencida ou empresa bloqueada: o servidor recusa o acesso de administradores e vendedores da empresa.
- 8 tentativas de login erradas bloqueiam aquele e-mail e IP por 10 minutos.
- Os dados da tela atualizam sozinhos a cada ~25 segundos (e ao voltar para a aba).

## 7. Limites desta versão

- Não envia e-mails sozinho. Cobranças por e-mail e WhatsApp abrem o seu aplicativo com a mensagem pronta. Senhas esquecidas são redefinidas por quem administra.
- Pensado para dezenas de empresas e centenas de vendedores em um único servidor. Acima disso, vale migrar o banco para PostgreSQL.
- Anexos de até 2 MB por confirmação, guardados dentro do banco.
- O e-mail de cada pessoa é único em todo o sistema (o mesmo e-mail não pode ser vendedor em duas empresas).
