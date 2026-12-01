- Changelog

    01/12: Actualizado todo en base al procedimiento real que se va a llevar a cabo: Atributo extra revisor secundario, rondas reales en función de problemas definidos

    16/09: Actualizado Procedimiento General, para tener en cuenta el estandar taxonómico

    19/06: Revisión partes del procedimiento general tras comentarios de Juan Carlos

    08/05: Añadido Low Annotation Confidence en la parte de “Cómo anotar una imagen”

    13/04: Minor fixes antes de compartir el documento

    10/04: El valor por defecto para contrast ahora es Unknown_Contrast

    19/03: Añadidas reglas NO-00000000 para el specimen_ID

    17/03: Revisado modelo de datos con los nuevos cambios y actualizado el procedimiento a la idea de rondas y grupos

    16/03: Ahora el contraste son 3 niveles, el atributo de la superficie queda más claro y añadidos otros ejemplos con fotos

    11/03: Reestructuración cómo anotar una imagen. Añadidos primeros ejemplos con fotos y estructura desplegables. Modificados niveles tafonómicos.

    10/03: Finalización primera versión

    09/03: Inicio del documento y de la primera versión


# Modelo de datos

| **Campo** | **Descripción** | **Valores** | **Etiquetas unknown (por defecto)** | Comentarios |
| --- | --- | --- | --- | --- |
| uuid | Identificador de cada imagen dentro del sistema | 8 carácteres HEX | Siempre conocido | - |
| specimen_ID | Identificador del museo para cada fósil (etiqueta) | <prefijo><separador><numero><separador><placa/contraplaca> | UNK-00000000 | (1) |
| original_path | Paths con la ubicación inicial de la imágen y todos sus duplicados | paths separados por ; | Siempre conocido | - |
| macroclass | Nuestras clases generales para tener el problema simplificado | Pisces, Botany, Tetrapoda, Arthropoda, Insects, Ichnofossils, Vermes, Mollusca, Unknown | Unknown | Arthropoda no incorpora Insects |
| kingdom, subkingdom, phylum_division, subphylum,	superclass, class, subclass, infraclass, order, suborder, infraorder_superfamily, family, subfamily, genus, species
 | Niveles taxonómicos del especímen | Strings, según lo definido en el estándar de anotación (accesible en la AppWeb) | Unknown_Class |  |
| specimen_intactness | Independientemente de su conservación, cuánto del fósil físico se puede observar en la foto | Fully_Visible, Partially_Visible, Unknown_Completeness | Unknown_Completeness | - |
| surface_integrity | Cómo está la superficie del fósil | Intact, Chipped, Fissured, Separated, Unknown_Physical_Integrity | Unknown_Physical_Integrity | - |
| visual_contrast | Cómo de bien se distingue el fósil de la roca | Good, Medium, Bad | Unknown_Contrast | - |
| visual_contrast_v2 | Cómo de bien se distingue el fósil de la roca para el anotador secundario | Good, Medium, Bad | Unknown_Contrast | - |
| campaign_year | Año de la campaña en la que se extrajo el ejemplar | Cuatro dígitos (un año) | 0000 | En caso de que haya conflicto, se toma el menor año. Si solo se sabe el año en el que se tomó la foto, se usa ese. No se anota desde el CVAT. |
| noise | Flag para marcar que la imagen es ruido | 0/1 | 0 | Ruido significa que la imagen no es de fósiles |
| multiple_different | Flag para marcar que la foto contiene múltiples fósiles distintos | 0/1 | 0 | Estos fósiles tienen distintos specimen_id |
| part_counterpart | Flag para mostrar que la foto contiene varios fósiles, pero son la placa y contraplaca del mismo espécimen | 0/1 | 0 | Ambos lados tienen el mismo especimen_id (excepto posiblemente por el A/B) |
| different_condition | Flag para marcar que la foto es de un fósil en condiciones distintas a las usuales | 0/1 | 0 | Lo normal es la roca sobre una superficie y la foto relativamente paralela a la cara del fósil. Un ejemplo de condición diferente serían fotos de microscopio |
| low_annotation_confidence | Aunque haya una anotación, esta flag indica que puede haber errores grandes, y que se solicita una validación posterior | 0/1 | 0 | Para casos donde se crea ver el fósil pero no se esté nada seguro |
| polygon | Polígono que rodea el fósil. No es la máscara de segmentación, pero es un polígono que rodea el fósil | Coordenadas de los puntos en la imagen | [] | No hace falta ir al detalle, pero tratar de mantener en el interior del polígono solo fósil y roca |

(1) El valor definido es:

<prefijo><separador><numero><separador><placa/contraplaca>

con:

- Prefijos conocidos: LH, ADR, CER-BUE, K-BUE, MCCM-LH
    - MCCM-LH es el nuevo LH. Son lo mismo. No hace falta cambiar manualmente uno por otro porque se van a unificar automáticamente
- Separadores conocidos: -, _, ‘ ‘. En el dataset usamos siempre -
- Número: Son cifras numéricas, pero hay distinta cantidad de dígitos
- Placa/contraplaca: a, b, ab con y sin mayúsculas, en el dataset usamos minúsculas

En ningún caso hay que inventarse nada, si viene dado, se anota el que viene dado, si no:

- Si no se tiene información (no hay ninguna anotación) se usa UNK-00000000
- Si no se sabe, y al anotar se comprueba que en la imagen no se ve, se usa NO-00000000

# Procedimiento general

Se va a usar CVAT for Images 1.1 (XML) como formato de anotación y CVAT como herramienta de anotación

1. Primera versión de la guía de anotación
    - El documento tendrá una primera versión completa antes de comenzar ningún tipo de anotación
2. Separar rondas y grupos de anotación
    - Las rondas serán las siguientes (definidas en base a problemas concretos):
        - R0: Rondas de calibración. Contienen de todo, y sirven para afinar la guía. Sus polígonos no se conservan
        - R1: Problema balanceado de macroclase con las cuatro macroclases principales (Botany, Pisces, Arthropoda, Insects).
            - Por cada macroclase, 50 especímenes de test, 50 de val y 150 de train, una sola imagen por espécimen y repartidas entre campañas.
            - Solo imágenes con specimen_id y taxonomía hasta family o más (en Insects basta con order)
        - R2: El mismo problema pero más grande.
            - Hasta 100 especímenes de test y val, y hasta 400 imágenes de train por macroclase. Insects no llega a esas cifras porque tras quitar duplicados no hay suficientes especímenes
        - R3: Todo Botany.
            - Permite trabajar dentro de la macroclase, con los seis géneros que tienen 50 especímenes o más (Montsechia, Weichselia, Onychiopsis, Iterophyllum, Zamites y Podozamites)
        - R4: Todo Tetrapoda.
            - Se deja fuera de R1 y R2 porque su test es casi todo anfibios, todos los mamíferos son un único espécimen (Spinolestes) y la mayoría no tiene specimen_id.
            - Al anotar se lee el specimen_id de la etiqueta cuando se vea, para poder rehacer el split y que entre después como quinta macroclase
        - R5: Resto de imágenes de las cuatro macroclases principales con specimen_id y taxonomía hasta family o más, ya con la distribución natural (desbalanceada)
        - R6: Resto de imágenes de las cuatro macroclases principales, con taxonomía solo hasta class o macroclass, o sin specimen_id
        - R7: Macroclases minoritarias (Ichnofossils, Mollusca, Vermes)
        - R8: Imágenes sin macroclase. Además del polígono hay que anotar la macroclase, partiendo de la que sugiera el modelo
- Las imágenes de otros yacimientos quedan fuera de momento
- De R1 a R8, todas las rondas tendrán distintos grupos. Estos grupos son las macroclases que tenemos.
    - De esta forma se anotan todas las plantas juntas, todos los peces juntos y así sucesivamente, para que se pueda uno acostumbrar a lo que está anotando y sea más eficiente
    - Dentro de cada ronda el orden de los grupos es Botany, Pisces, Arthropoda, Insects. Dentro de cada grupo, primero test, luego val y luego train
    - En R8, como no hay macroclase, los grupos se hacen con la macroclase que predice el modelo
- Cada ronda deja un problema cerrado (train, val y test) que se puede entrenar mientras se anota la siguiente
- A 100 imágenes por hora, las rondas R1 a R5 (todo lo bien documentado, más Botany y Tetrapoda) son unas 80 horas, y el dataset completo unas 176. La siguiente figura tiene una idea general de lo que sería el plan completo:

    !image.png

- (La separación por rondas y grupos es lógica, a nivel físico no se modifica el dataset)
1. Iteración refinamiento de guía - Álex (Inicio R0)
    - Con ello, Álex anotará grupos de la ronda de calibración (batches de 100 imágenes), apuntándose dónde la guía se ha quedado corta y actualizándola después de cada batch
    - Cuando la guía parezca ser consistente para Álex, se pasará a la siguiente fase
2. Iteración refinamiento de guía - Álex, JC
    - La idea es lo mismo que lo anterior, pero ahora hay más gente, para ver dónde la guía sigue sin quedar clara
    - Habrá un overlap de 30% entre los tres para comprobar discrepancias, e incialmente 500 imagenes por persona
    - En la práctica, JC solo ha anotado 100 imágenes. Se han hablado discrepancias y este documento se ha adaptado de forma acorde
3. Anotación imágenes primera ronda de anotación (R1)
    - Anotador principal (De momento Álex): Se anotarán todas las imágenes de la primera ronda de acuerdo a la parte final de este documento. Grupo de anotación a grupo de anotación.
    - Anotador secundario (De momento JC): Revisará las anotaciones de Álex, y tendra un único campo de contraste secundario que anotar, con la idea de 1) Validar la anotación inicial y 2) Dar otro juicio de cómo de difíciles son las imágenes. Grupo de anotación a grupo de anotación.
4. Repetir (5) con el resto de rondas.
5. Refinar anotaciones

    Valorar si paleo ayuda con anotación de algún tipo

    - Para que puedan validar lo que hemos hecho, y completar o refinar lo que pueda hacer falta
    - Esto es aplicable tanto a labels taxonómicas, como polígono y demás.
    - Por decidir exáctamente cómo hacerlo una vez lleguemos a este punto
    - En general, si esto ocurre, probablemente sea solo con las que hemos flaggeado como low confidence, o porque necesitemos más anotaciones de X clase, y les pasemos solo esas. Idealmente les pasaríamos todas las que pudieramos.

# Cómo anotar una imagen

### 1. Quick flags

Comprobar los cuatro flags. Si cualqueira de ellos se selecciona, pasar a la siguiente imagen

- Noise

    Se activa si la imagen no es de un fósil o no se puede usar

    - Ejemplo positivo

        !image.png

        !image.png

    - Reglas especiales
        - Imágenes claramente pixeladas se consideran ruido

            !image.png

        - Imágenes movidas o desenfocadas también se consideran ruido

            !image.png

- Multiple Different

    Se activa si la imagen contiene múltiples fósiles de distintos espécimens

    - Ejemplo positivo

        !Varios con distintas etiquetas

        Varios con distintas etiquetas

        !Muestras heterogéneas

        Muestras heterogéneas

        !Placa/Contraplaca

        Placa/Contraplaca

    - Reglas especiales / Casos de duda
        - Si hay algún otro restillo pero no es significativo respecto al principal, consideramos solo al predominante, no se considera como múltiples fósiles

            !image.png

        - Si hay muchos trozos de lo mismo se considera un único fósil

            Trozos por ejemplo de plantas. Si, por ejemplo, son dos peces completos, si se consideran múltiples fósiles

            !image.png

        - Si hay varios que están en distintas piedras, y por lo tanto deberían tener distinto specimen_id, entonces son multiples fossils

            !image.png

- Part Counterpart
    - Ejemplo positivo

        !Placa/Contraplaca

        Placa/Contraplaca

        !image.png

- Different Condition

    Se activa si la imagen está en una condición distinta a la habitual

    La condición habitual es una foto directa al fósil más o menos paralela a la superficie del fósil (Iluminación no se considera)

    Entorno distinto es, por ejemplo, fotos de la preparación de un fósil desde lejos, fotos ultravioleta, microscopio…

    - Ejemplo positivo

        !Foto con láser

        Foto con láser

        !Imagen de electrón

        Imagen de electrón

        !Foto con un filtro de blanco y negro

        Foto con un filtro de blanco y negro

- Low Annotation Confidence

    Se activa cuando no se está seguro de algo. Es el botón de “auxilio” cuando se considera por alguna razón hace falta conocimiento experto. Algunos ejemplos

    - Viendo la imagen, da la sensación de que es ruido pero no se está segura/o
    - Se ha anotado algo que se cree que puede ser el fósil, pero igual se ha anotado un trozo de la roca y el fósil era otra cosa
    - No se está seguro de si el trazado que se ha hecho del fósil es el correcto

    Usar este flag se desmotiva un poco porque en general surge mucha duda anotando, pero si no se anota nada pues no se tienen anotaciones. Independientemente, mejor usar el flag a introducir ruido


### 2. Specimen ID

Usar el path original y la imagen para anotar/validar el specimen_id

- En caso de que haya varios prefijos, priorizar MCCM-LH > LH > ADR

    !image.png

    !image.png

- En caso de discrepancia se prioriza lo que ponga en la imagen

    A no ser que entre en conflicto con MCCM-LH > LH > ADR

    !image.png

- Si en el path viene como PB(espacio)(número), es LH-(número)
- Anotar NO-00000000 si no hay anotación previa y en la imagen no se ve

    En las primeras rondas solo vamos a anotar las que tengan specimen_ID, así que no hay problema porque si lo hay se prioriza el que haya (a no ser que entre en conflicto con las reglas anteriores)

    Tengo un TODO de modificar cómo se puede anotar el specimen_ID para que sea mas cómodo cambiar entre UNK-00000000, NO-00000000 y las etiquetas que existen


### 3. Polígono

Tras clickar “Draw Fossil Polygon”, rodearlo pulsando shift para que se vayan poniendo los puntos. Enter para completar

Click derecho te borra un punto, al terminar puedes corregirlos también

- Es rodearlo acercándose a los contornos, pero no hacer la máscara

    !image.png

- Si no lo vemos, no se anota (igualmente, si se ve algo, “jugársela”, que si no perdemos muchas imágenes)
- Te puedes salir de los bordes de la imagen, que al darle a enter se harán las líneas rectas perfectas por los márgenes

    !Al pulsar enter, los puntos sobre el blanco se hacen una línea recta en el borde

    Al pulsar enter, los puntos sobre el blanco se hacen una línea recta en el borde

- Si la roca se corta de golpe y debajo cambie el fondo, seguir el contorno de la roca

    !El fondo es la mesa, natural

    El fondo es la mesa, natural

    !El fondo es artificial

    El fondo es artificial

    !El fondo es otra roca igual, no hace falta dibujar el borde porque el fondo sigue siendo la misma roca

    El fondo es otra roca igual, no hace falta dibujar el borde porque el fondo sigue siendo la misma roca

- Si hay varios trozos del mismo fósil, unirlos en un solo polígono con el mínimo de roca

    !Aquí lo importante es clickar sobre puntos ya existentes para ir de un polígono al otro

    Aquí lo importante es clickar sobre puntos ya existentes para ir de un polígono al otro

    !Este caso junta además con la roca que se corta de golpe y cambia el fondo

    Este caso junta además con la roca que se corta de golpe y cambia el fondo

- Cuando hay un círculo a mano, intentar que el polígono quede dentro de ese círculo

    !image.png

- Si todo el fondo no es roca, no hace falta hacer todo el polígono, la textura del fondo es ese fondo distinto

    !image.png


### 4. Tafonomía

- specimen_intactness

    Realmente no somos capaces de saber si un ejemplar está completo o no, pero si podemos ver el fosil, y decir si falta un trozo (la roca se ha partido y falta un trozo) o todo lo que se ha conservado se sigue viendo. Este atributo hace referencia al estado de la roca en la que la unidad biológica se ha preservado, no a cuánta parte de esa unidad biológica se puede verd

    - Niveles
        - Fully visible

            Se ve toda la parte del fósil que se ha impreso en la roca. Esto no significa toda la unidad biológica, si no que el fósil no está partido de forma que perdemos la información

            - Ejemplos

                !Ramita de una planta

                Ramita de una planta

                !Algún tipo de insecto/artrópodo del que no tenemos el conocimiento para decir que está entero biológicamente, pero si que estamos viendo todo lo que se ha conservdo

                Algún tipo de insecto/artrópodo del que no tenemos el conocimiento para decir que está entero biológicamente, pero si que estamos viendo todo lo que se ha conservdo

                !Un pez del que no se ha preservado el final de la cola. La roca está completa aunque falte un trozo por preservar

                Un pez del que no se ha preservado el final de la cola. La roca está completa aunque falte un trozo por preservar

        - Partially visible

            El fósil está partido y perdemos la información

            Si has tenido que salirte de la imagen para anotar, o recorrer el borde de la roca, es porque es partially visible

            - Ejemplos

                !Planta en la que si la roca fuera más grande tendríamos más información

                Planta en la que si la roca fuera más grande tendríamos más información

                !Roca pratida que corta la información aunque detrás tengamos una roca igual en la foto

                Roca pratida que corta la información aunque detrás tengamos una roca igual en la foto

                !Parcialmente visible porque la foto corta el resto de partes preservadas del fósil

                Parcialmente visible porque la foto corta el resto de partes preservadas del fósil

                !Si estuviera a medio desenterrar sería fully_visible. Pero como hay claramente una rotura en la roca que parte el fósil es partially. No have falta anotar el polígono por la rotura porque el fondo sigue siendo la misma roca

                Si estuviera a medio desenterrar sería fully_visible. Pero como hay claramente una rotura en la roca que parte el fósil es partially. No have falta anotar el polígono por la rotura porque el fondo sigue siendo la misma roca

        - Unknown

            Como anotadores, no estamos seguros

    - Si está a medio desenterrar consideramos fully visible, porque independientemente de la unidad biológica vemos todo lo que hay expuesto

        !image.png

        !image.png

    - Si se corta una cantidad ínfima del fósil, se considera completo

        Esto igual añade un poco de subjetividad, en caso de duda es parcial, pero hay casos donde lo que falta es un porcentaje muy muy pequeño

        !image.png

        !image.png

- surface_integrity

    Cómo está la superficie del fósil

    - Niveles
        - Intact

            Dentro de que es roca, la superficie no muestra grietas o muescas

            - Ejemplos

                !image.png

                !image.png

        - Chipped

            Hay artefactos (como picotazos) sobre el fósil que modifican la impresión

            !image.png

        - Fissured

            El fósil tiene grietas, pero están juntas y la continuidad del fósil no se ve afectada. Las piezas a los dos lados de la grieta encajan sin generar grandes huecos

            Las grietas pueden ser roturas o que haya un estrato de roca distina atravesando el fósil

            Si tiene grietas y picotazos prevalece fissured

            - Ejemplos

                !image.png

                !image.png

                !image.png

                !image.png

        - Separated

            El fósil tiene grietas, y está separado por ellas, o bien faltando trozos, o bien añadiendo espacios extra porque no encajen perfectamente los laterales

            - Ejemplos

                !image.png

                !image.png

                !image.png

                !image.png

                !image.png

    - Si está a medio desenterrar consideramos como si lo que vemos fuera todo el fósil

        !Intact aunque haya unos trozos con roca por encima

        Intact aunque haya unos trozos con roca por encima

    - Si falta un trozo, consideramos como si lo que vemos fuera todo el fósil

        !Intact aunque haya habido una grieta que ahora hace que nos falte un trozo. Lo que vemos no tiene artefactos así que Intact

        Intact aunque haya habido una grieta que ahora hace que nos falte un trozo. Lo que vemos no tiene artefactos así que Intact

- Contraste con la roca

    Qué tal se ve el fósil respecto a la roca

    - Niveles
        - Good

            Como anotador, has visto el fósil a primera vista o de forma muy evidente. Incluso si la imagen fuera pequeña, destacarías su presencia rápidamente.

            El fósil contrasta con la roca o, aunque tenga un color similar, se distingue perfectamente, por lo que no hay confusión y es fácil seguir sus límites.

            - Ejemplos

                !image.png

                !image.png

                !image.png

        - Medium

            El fósil se ve y lo has podido anotar, pero has tenido que fijarte y centrarte para encontrarlo o poder separar partes. Si la imagen fuera pequeña, es probable que no lo vieras.

            Su apariencia o color es muy similar al de la roca y cuesta un poco distinguirlo, pero prestando atención se puede separar visualmente.

            - Ejemplos

                !image.png

                !image.png

                !image.png

                !image.png

        - Bad

            Cuesta muchísimo ver el fósil. O bien no lo encuentras, o bien crees que lo has anotado pero tienes muchas dudas e inseguridad sobre la anotación hecha.

            El fósil se confunde casi por completo o totalmente con la roca.

            - Ejemplos

                !image.png

                !image.png


        En caso de duda se anota el nivel inferior

        (Mirando los ejemplos, tener en cuenta que tendemos a ver mejor el fósil una vez que tenemos el contorno dibujado alrededor)

    - Si hay varios niveles a la vez, se anota el más bajo

        !En este caso, las partes negras se ven bien, pero hay partes que no tienen color y solo han modificado la parte de la roca. Sería bad porque se ve, pero se confunde

        En este caso, las partes negras se ven bien, pero hay partes que no tienen color y solo han modificado la parte de la roca. Sería bad porque se ve, pero se confunde


### 5. Extras

- Clases taxonómicas

    No tenemos el conocimiento para modificarlas, pero si identificamos un error (por ejemplo, vemos una hoja, que su macroclase no es Botany) podemos corregirlas.

    No es el objetivo, porque no hay tantas macroclases que podamos identificar con seguridad

- (uuid y año no se comprueban)
- Casos interesantes particulares
    - Multiples ejemplares iguales + polígonos inconexos

        !image.png

    - Rama parcialmente visible

        El tallo no parte por un solo sitio

        !image.png


Ejemplos encontrados que generen dudas (copiar aquí):

# Cambios concretos en esta revisión

1. Terminar el plan del orden que define tareas → Anotación una vez tengamos los datos deduplicados
2. Reescribir las rondas según ese plan. La idea es que hay un grupo de anotadores principales (Alex de momento) y secundarios (JC). Los principales anotan según lo que hay ahora mismo recogido en esta guía. Los secundarios, revisan la anotación de los principales, y tienen su propio atributo que mide lo fácil que es la imagen o no. Cual es la mejor forma de esto? Igual otro flag de contraste? Tiene que ser algo que se pueda defender como objetivo, no vale un easiness o algo así
3. En cvat, añadir ese atributo para los anotadores secundarios, tienen que poder usar las teclas del teclado de alguna forma para poder hacer siguiente→anotar→siguiente→anotar y así poder ir rápido. También necesitan una forma de poder elegir si ven, o no, los poligonos anotados, para no sesgarse, pero poder verlos en caso de que no encuentren el fosil ellos.
4. Cambiar el label de multiple fossils a placa/contraplaca y multiple different. De esta forma, cuando hay varios en vez de marcarlos y pasar, se marcan en el caso que sean, y se anota un polígono por fosil. Luego se puede postprocesar, y en caso de que sean el mismo se aprovecha la anotación. Si son distintos, mantenemos marcar flag y pasar al siguiente
5. Con ello, volver a generar las rondas de anotación y cargarlas de nuevo