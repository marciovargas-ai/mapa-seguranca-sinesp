#!/bin/bash
# Teste de rede da busca de endereço do painel (roda no GitHub Actions; o container não acessa esses sites)
UA="mapa-seguranca-teste/1.0"
echo "== Link curto do Google Maps: redirecionamentos =="
curl -s -o /dev/null -D - --max-redirs 0 "https://maps.app.goo.gl/9RdkM9mFvgvrYUMG6" | grep -i "^location\|^HTTP"
echo "== Seguindo até o fim =="
curl -sL -o /dev/null -w "%{url_effective}\n" "https://maps.app.goo.gl/9RdkM9mFvgvrYUMG6"
for q in "RS-118, km 15 - n-8170 - Neópolis, Gravataí - RS, 94100-420" "km 15, n-8170, Neópolis, Gravataí, RS" "n-8170, Neópolis, Gravataí, RS" "Neópolis, Gravataí, RS"; do
  echo "== Nominatim: $q =="
  curl -s -G -A "$UA" "https://nominatim.openstreetmap.org/search" --data-urlencode "q=$q" -d format=jsonv2 -d limit=1 -d countrycodes=br | head -c 400; echo; sleep 1.5
done
echo "== ViaCEP 94100-420 =="; curl -s https://viacep.com.br/ws/94100420/json/ | head -c 300; echo
