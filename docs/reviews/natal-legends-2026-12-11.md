# Natal das Legends

Implementação: edição com 20 jogadores, chances 45/35/15/5, embalagem e verso natalinos, troca de faces na coleção, filtro por pacote e paginação no servidor. A seleção continua limitada ao cliente autenticado. Nenhuma compra histórica é alterada.

O preço foi aprovado pelo usuário em R$25,00 e fixado em 2500 centavos no release e na simulação. Natal mostra o preço direto, sem valor anterior ou desconto inventado. O cadastro está preparado em `supabase/releases/envelope_natal_2026.sql` e permanece inativo até a publicação dos assets. Nada foi aplicado em produção.

Validação final em 12/12: 43 testes automatizados aprovados, incluindo as 80 combinações no banco local, sete estados não pagos, preço adulterado, outro cliente, webhook repetido, preservação do snapshot e do verso, filtros e paginação, volta do Pix, simulação e concessões. O teste da vitrine cobre os quatro pacotes, inclusive Natal por R$25,00. ESLint e TypeScript sem erros. Build de produção `next build --webpack` concluído com código de saída 0. A prévia local compilou com HTTP 200 e foi removida antes do build.

Inspeção no navegador: desktop 1265×712 e celular 390×844. Conferidos vitrine, preço, modal com 20 jogadores, quatro cores sem porcentagens, simulação sem pagamento real, troca de verso/frente por clique e Enter, verso natalino e verso padrão, filtro por Natal/Lendas e busca vazia. Sem transbordamento horizontal nos estados medidos. Corrigidos a lista fixa de três pacotes da simulação e um estilo herdado que aplicava fundo dourado à face da carta.

Revisão de segurança do diff: autorização das ações e geração criptográfica dos sorteios preservadas. Filtros aceitam somente coleções conhecidas e sempre restringem a consulta ao cliente autenticado; o filtro por catálogo usa join interno para restringir também os registros principais. A troca de faces é local e não chama o servidor. Não houve alteração de permissões, RLS, função de pagamento ou função de abertura. As compras anteriores mantêm snapshots e resultados. O release adiciona somente a edição Natal e o campo visual do verso, mantendo o catálogo inativo inicialmente.

Limitações: a rede do ambiente local bloqueou as fotos remotas de algumas figurinhas (EACCES no otimizador), portanto a abertura visual completa que depende dessas fotos não foi concluída no navegador. Os sorteios e bloqueios financeiros foram testados no banco local; não houve Pix, compra, envio, concessão ou mudança em produção. Falta publicar a aplicação e aplicar o release antes de ativar o catálogo, mediante autorização do usuário.
