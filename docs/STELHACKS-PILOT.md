# StelHacks için 200–300 proje değerlendirme pilotu

**Öneri** Her projenin kodunu aynı ölçütlerle küçük modele okutun. Ardından ikinci tur kapasitesini sınırdaki projeler, eksik kanıtlar ve rastgele kalite kontrolü arasında paylaşın. Jüri tüm raporları görebilmeli ve her projeyi yeniden incelemeye alabilmeli.

SprintOS bir projeyi tek istekte değerlendirir. [StelHacks istemcisi](https://github.com/emirykl/StelHacks/blob/63d4406953219aa81ad3b870e2213cd0673edc42/backend/reviewer/src/sprintos.ts) beş işi paralel yürütür, proje notlarını ve etkinliğin kriterlerini gönderir. [Ağırlık hesabı](https://github.com/emirykl/StelHacks/blob/63d4406953219aa81ad3b870e2213cd0673edc42/backend/reviewer/src/schema.ts) istemcide yapılır. Bu tasarımda proje kuyruğu ve kalıcı raporlar platformda kalır. SprintOS seçim, ödül veya ödeme kararı vermez.

## Bütçe

Tüm havuzu GPT-6 Luna, finalistleri GPT-6.2 Sol okur. İkisi de projenin kodunu üç kez inceler ve kriter
başına ortanca puan alınır. Tutarlar yalnızca model çağrılarını kapsar. `pnpm review:pilot 300 15` ile
kendi sayılarınız için yeniden hesaplayın.

| Senaryo | 100 + 15 | 200 + 15 | 300 + 15 | 300 + 30 |
| --- | ---: | ---: | ---: | ---: |
| Her projeye Sol | $9,13 | $18,26 | $27,39 | $27,39 |
| **Luna ile havuz, Sol ile finalistler** | **$2,06** | **$2,75** | **$3,45** | **$4,82** |

- 31 Aralık 2026'da 25 gerçek projede ölçüldü. Luna üç okumayla proje başına $0,0069 tuttu.
- Sol tek okumayla 15 projede ortalama $0,056 tuttu. Üç okuma için tablodaki $0,091 **hesaptır**.
- İlk okuma istemi OpenAI önbelleğine yazar, sonraki ikisi onu indirimli okur. OpenAI önbelleğe yazmayı
  %25 zamlı faturalar. Tek okumada bu yüzden kapatılır.
- [Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) için bir milyon giriş / çıkış tokenı
  $0,10 / $0,50. [Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) için $2 / $10.
  Fiyatları ve yeni modelleri her etkinlikten önce kontrol edin.
- **Etkinlikten önce OpenAI bakiyesini kontrol edin.** Bakiye biterse bütün incelemeler 503 döner.

## Yöntem nasıl seçildi

Ağustos 2024'te sonuçlanan herkese açık bir Stellar yarışmasından 25 proje, yarışma bittiği andaki kodlarıyla
okutuldu. Jürinin seçtiği üç kazanan bu projelerin içindeydi, modele söylenmedi.

| Yöntem | Doğrulanamayan kriter | Yarışma birincisinin sırası | 25 projenin maliyeti |
| --- | ---: | ---: | ---: |
| Eski dosya sırası, GPT-6 Luna, 5 okuma | %25 | 11 | $0,23 |
| Eski dosya sırası, GPT-5.6 Luna, 3 okuma | %19 | 13 | $0,27 |
| Eski dosya sırası, GPT-6.1 Terra, 1 okuma | %45 | 8 | $0,66 |
| Eski dosya sırası, GPT-6.2 Sol, 1 okuma | %21 | 8 | $1,26 |
| **Yeni dosya sırası, GPT-6 Luna, 3 okuma** | **%8** | **4** | **$0,17** |
| Yeni sıra, üç kat fazla kod, GPT-6 Luna, 3 okuma | %10 | 9 | $0,25 |

- **En büyük kazanç modelden değil, doğru dosyaları okutmaktan geldi.** Eski sıra lisans ve ayar dosyalarını
  satın alma ekranından önce okuyordu.
- Yeni yöntem baştan ikinci kez çalıştırıldı. İki çalıştırmanın ilk 10'u aynıydı. Toplam puan ortalama 3,8,
  en çok 18 oynadı.
- Sol, Luna'nın ilk 15'ini okudu. Sol'un ilk dördü Luna'nın ilk 8'indeydi, beşincisi 13. sıradaydı.
  **Bu yüzden Sol'a 10 değil en az 15 proje gönderin.**
- Üç kazanan da Luna'nın ilk 15'indeydi. Sol birinciyi 4., diğer ikisini 10. ve 11. sıraya koydu. Jüri koddan
  başka şeylere de baktığı için aynı ilk 3 beklenmemeli.
- Sol'da üçüncü ile dördüncü arasında 0,7 puan vardı. İlk 3'ü puan farkına göre değil, ilk 5'in
  raporlarını jüriye okutarak seçin.
- 25 proje küçük bir örnektir ve üç kazanan zayıf bir cevap anahtarıdır. Dosya sırası bu projelere bakılarak
  düzeltildi, yani sonuç başka etkinliklerde daha düşük çıkabilir.

- [OpenAI Batch](https://developers.openai.com/api/docs/guides/batch) uygun asenkron işler için %50 indirim ve 24 saatlik işlem penceresi sunuyor. Bu seçenek mevcut senkron API'ye dahil edilmedi. Ertesi gün sonuçlanabilecek etkinliklerde, dosya saklama ve silme koşulları platformla netleştikten sonra düşünülebilir.

## Örnek kriterler

Organizatör her kategorinin kriterlerini, beklediği kanıt türünü ve ağırlıklarını başvurular kapanmadan belirler. Aşağıdaki dağılım pilot önerisidir. Etkinliğin kayıtlı kriterleri önceliklidir.

| Kriter | Ağırlık | Puanı destekleyen kanıt | Jüri kontrolü |
| --- | ---: | --- | --- |
| Teknik uygulama | %30 | `source` ile ana işlev ve hata yolu | Örnek dosya uygulamayı temsil ediyor mu? |
| Stellar kullanımı | %25 | `source` ile asıl akıştaki ağ veya kontrat çağrısı | Dağıtım ve işlem kayıtları doğru ağda mı? |
| Ürün ve demo | %20 | `demo` ile kullanıcı akışının okunabilen kısmı | Jüri videoyu izledi mi, ana akış gerçekten çalışıyor mu? |
| Sorun ve kullanıcı değeri | %15 | Hedef kullanıcı, sorun ve ölçülebilir sonuç için belge | İddialar bağımsız kanıtla destekleniyor mu? |
| Tekrar üretilebilirlik | %10 | Kurulum adımları ve test çıktısı | Test sonucu incelenen sürüme mi ait? |

Örnek puan çapaları teknik uygulama için şöyle kullanılabilir. Ana işlevin açıkça sabit bir örnek değer döndürmesi 0–24, çalışan ana yol ve eksik hata kontrolü 25–79, gereken yolların kanıtla gösterilmesi 80–100 aralığına girer. Dosya okunamadıysa `cannot_verify` kullanılır. Bir testin kaynak kodunu okumak testin çalıştığını göstermez. Salt güvenlik uyarısı puanı değiştirmez.

## Pilot ayarları

Aşağıdaki ayarları önce ayrı bir test dağıtımında deneyin. Model ve örnekleme ayarları dağıtımın bütün Review API anahtarlarına uygulanır. Modeller için bir şey yazmak gerekmez, varsayılanlar Luna ve Sol'dur.

```dotenv
SPRINTOS_GITHUB_PUBLIC_TOKEN=
SPRINTOS_REDIS_REST_URL=
SPRINTOS_REDIS_REST_TOKEN=
```

1. GitHub için yalnızca herkese açık depoları okuyabilen ayrı bir `SPRINTOS_GITHUB_PUBLIC_TOKEN` tanımlayın. [GitHub REST kotaları](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) kimliksiz erişimde IP başına saatte 60, standart kullanıcı doğrulamasında saatte 5.000 istektir. İkincil limitler ve aynı hesaptaki diğer çağrılar kullanılabilir kapasiteyi azaltabilir. Anahtar varsa dosyalar toplu okunur ve havuz aşaması kodu da görür. Anahtar yoksa havuz yalnızca README ve üstveriyi okur, derin inceleme bir repo için 63 isteğe kadar çıkar. Birden çok GitHub bağlantısı bu hesabı değiştirir.
2. Birden çok sunucuda aynı [Redis REST](https://upstash.com/docs/redis/features/restapi) hizmetini `SPRINTOS_REDIS_REST_URL` ve `SPRINTOS_REDIS_REST_TOKEN` ile ayarlayın. İkisi de boşsa limitler her süreç için ayrıdır. Örneğin bir saatlik 330 çağrılık pilotta, tekrar payı dahil 400 istek/saat kapasiteli bir anahtar planlayın. Varsayılan 20 istek/saat. Sağlayıcı harcama ve hız limitlerini ayrıca kontrol edin.
3. Aynı sürümü değerlendirmek için mümkünse depo kökünü `https://github.com/owner/repo/tree/<commit-sha>` biçiminde gönderin. Dal adı değişebilir. Model sürümünü, `evaluation.rubric_hash`, rapor hash'ini ve gerçek kullanım bilgisini platformda kayıt altına alın. İstek başına bir rapor döner. Ağ kopması sonrası tekrar çağrı ek maliyet oluşturabilir.
4. **StelHacks istemci değişikliği** İstemci bugün kendi ağırlıklı puanını üretirken bütün sayısal kriterleri kullanıyor. `cannot_verify` satırlarında sayısal değer 0'dır ve "yapılmamış" anlamına gelmez. Sıralamadan önce bu kayıtları ayırın. Herhangi bir eksikte SprintOS'un `evaluation.weighted_score` alanı boş kalır. Mevcut istemcinin bu alanı okumadığına dikkat edin. Ağırlıkları iki kez uygulamayın. `evidence_type` ve `weight_bps` ile ilgili ayrıntılar [API belgesinde](REVIEW-API.md).
5. Örnek bir ikinci turda 30 yerin 15'ini karar sınırındaki projelere, 10'unu düşük güven veya eksik kanıta, 5'ini kategori bazlı rastgele kontrole ayırın. Kalan belirsiz projeleri insan incelemesine alın. Erişilemeyen demo veya video için jüriye özgün bağlantıyı gösterin. Otomatik eleme yapmayın.

## Kaliteyi ölçme

[Değerlendirme rehberindeki](https://developers.openai.com/api/docs/guides/evaluation-best-practices) insan puanlarıyla karşılaştırma yaklaşımını kullanın. Farklı kategorilerden yaklaşık 30 projeyi iki jüri üyesi birbirlerinin ve modelin notlarını görmeden puanlasın. Kriter anlaşmazlıklarını görüşüp referans puanı belirleyin. Örneklerin bir kısmını ayar yapmak için kullanın ve kalanında sonucu ölçün. Aynı sürümler üzerinde küçük model ile derin modeli karşılaştırın.

Yerel bir JSONL dosyasında her satıra bir API yanıtı ve yanına kriter kimlikleriyle `"judges": {"technical": 82, "demo": 71}` alanını koyun. Dosyayı repoya eklemeyin. `pnpm review:pilot 300 30 /path/to/pilot.jsonl` ağ çağrısı yapmadan rapor hash'ini kontrol eder, model ve inceleme türü başına şu ölçümleri üretir.

- Eşleşen jüri notu sayısı ve bu notlarla ortalama mutlak puan farkı. Doğrulanamayan kriterler bu ortalamaya girmez. Eksik kanıt oranını mutlaka yanında okuyun.
- Modelin en az 80, jürinin 50 altı verdiği belirgin anlaşmazlık sayısı. Her birinin alıntısını elle kontrol edin.
- Başarılı rapor başına yaklaşık maliyet ve o aşamanın etkinlik bütçesi. Başarısız ücretli çağrıları sağlayıcı faturasıyla ayrıca kontrol edin.

Küçük modele geçişi jüri üyelerinin kendi aralarındaki puan farkı ve kabul ettikleri eksik kanıt oranıyla karşılaştırarak kararlaştırın. İlk 20 projede gecikme, 429/503 oranı ve gerçek token dağılımını da ölçün. Beş paralel işte kaba süre tahmini her tur için proje sayısı × ortalama süre / 5. Yerel sentetik testler ücretli modelin doğruluğunu veya gerçek servis gecikmesini ölçmez.
