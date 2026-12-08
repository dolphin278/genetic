# Learn more

Where to go after genetic's own docs, in the order most people find useful:
start at the top, stop when you know enough for your problem. Words you do not
know are in the [glossary](./glossary.md).

Each item lists its level, its format, whether it is free, and what you will
get from it. Every link was opened and checked; the record of that check is at
the bottom of this file (view the source).

## Start here: no background needed

1. **[Evolutionary Computing](https://natureofcode.com/genetic-algorithms/)**,
   chapter 9 of _The Nature of Code_ by Daniel Shiffman.
   Entry · online book chapter with live sketches · free.
   Builds a genetic algorithm from scratch in JavaScript, one idea at a time,
   starting from monkeys typing Shakespeare. Assumes only basic programming.
   The best single place to start.

2. **[Genetic Algorithm: Introduction](https://www.youtube.com/watch?v=9zfeTw-uFCw)**,
   The Coding Train (Daniel Shiffman).
   Entry · video series · free.
   The same material as the chapter above, taught live on camera. Pick this
   if you prefer watching to reading.

3. **[Genetic Algorithms Explained By Example](https://www.youtube.com/watch?v=uQj5UNhCPuo)**,
   Kie Codes.
   Entry · short video · free.
   One worked problem (the knapsack: what to pack under a weight limit) coded
   from start to finish. The quickest way to see every piece of a genetic
   algorithm in action.

4. **[HTML5 Genetic Algorithm 2D Car Thingy](https://rednuht.org/genetic_cars_2/)**,
   red42 on GitHub.
   Entry · interactive demo in the browser · free.
   Watch random two-wheeled shapes evolve, round by round, into cars that
   cross bumpy terrain. Shows convergence and the effect of mutation better
   than any chart.

5. **[Evolved Virtual Creatures](https://www.youtube.com/watch?v=JBgG_VSP7f8)**,
   Karl Sims, 1994.
   Entry · 4-minute video · free.
   Simulated creatures whose bodies and brains were evolved to swim, walk and
   compete. Thirty years old and still the most vivid demonstration of what
   evolutionary search can invent.

6. **[Genetic Programming: Evolution of Mona Lisa](https://rogerjohansson.blog/2008/12/07/genetic-programming-evolution-of-mona-lisa/)**,
   Roger Johansson (Alsing), 2008.
   Entry · blog post with images · free.
   50 semi-transparent polygons tweaked at random until they look like the
   Mona Lisa. Strictly it keeps a single candidate rather than a population,
   but it is the clearest picture of "random tweaks plus a score" producing
   something nobody designed.

7. **[Evolved antenna](https://en.wikipedia.org/wiki/Evolved_antenna)**,
   Wikipedia.
   Entry · encyclopedia article · free.
   NASA's ST5 spacecraft flew an antenna whose odd, bent shape was found by an
   evolutionary algorithm. A short answer to "is this used for real things?".

8. **[Genetic algorithm](https://en.wikipedia.org/wiki/Genetic_algorithm)**
   and **[Evolutionary algorithm](https://en.wikipedia.org/wiki/Evolutionary_algorithm)**,
   Wikipedia.
   Entry · encyclopedia articles · free.
   The vocabulary, the history and links to every variant. Good for looking
   things up; dry as a first read.

## Go deeper: books and courses

9. **[An Introduction to Genetic Algorithms](https://archive.org/details/introductiontoge00mitc)**,
   Melanie Mitchell, MIT Press 1996
   ([DOI](https://doi.org/10.7551/mitpress/3927.001.0001)).
   Intermediate · short book · free to borrow from the Internet Archive.
   The friendliest book on the subject: short, clear prose, real
   applications and the theory of why it works, without heavy math.

10. **[Essentials of Metaheuristics](https://people.cs.gmu.edu/~sean/book/metaheuristics/)**,
    Sean Luke, 2nd edition.
    Intermediate · book · free PDF (Creative Commons).
    Genetic algorithms side by side with their relatives (hill climbing,
    evolution strategies, multi-objective methods), each as short
    pseudocode. The book to read when you want to write or tune these
    methods yourself.

11. **[Introduction to Evolutionary Computing](https://link.springer.com/book/10.1007/978-3-662-44874-8)**,
    A. E. Eiben and J. E. Smith, Springer, 2nd edition 2015.
    Intermediate · textbook · paid (often in university libraries).
    The standard course textbook for the whole field: representations,
    operators, parameter tuning, constraints, multi-objective search.

12. **[Clever Algorithms: Nature-Inspired Programming Recipes](https://cleveralgorithms.com/nature-inspired/evolution.html)**,
    Jason Brownlee, 2011.
    Intermediate · book with code recipes · free online.
    One page per algorithm with a summary, a strategy, pseudocode and runnable
    code. The evolution chapter covers genetic algorithms, evolution
    strategies, NSGA-II and more.

13. **[Genetic Algorithms in Search, Optimization, and Machine Learning](https://archive.org/details/geneticalgorithm0000gold)**,
    David E. Goldberg, Addison-Wesley 1989.
    Intermediate · book · free to borrow from the Internet Archive.
    The book that made genetic algorithms popular with engineers. Some advice
    is dated (it predates the real-number operators genetic uses, such as
    `sbx` and `polynomial`), but its explanations of why mixing good partial answers
    works are still the clearest.

14. **[A review on genetic algorithm: past, present, and future](https://pmc.ncbi.nlm.nih.gov/articles/PMC7599983/)**,
    S. Katoch, S. S. Chauhan, V. Kumar, _Multimedia Tools and Applications_
    2021 ([DOI](https://doi.org/10.1007/s11042-020-10139-6)).
    Intermediate · survey paper · free to read on PubMed Central.
    A map of the variants (encodings, operators, hybrids) and where each has
    been applied. Use it to find the right term to search for.

## Advanced: the research behind genetic

15. **[Adaptation in Natural and Artificial Systems](https://archive.org/details/adaptationinnatu0000holl)**,
    John H. Holland, 1975 (MIT Press edition 1992,
    [DOI](https://doi.org/10.7551/mitpress/1090.001.0001)).
    Advanced · book · free to borrow from the Internet Archive.
    Where genetic algorithms began, including the schema theory. Read it for
    history and theory, not for practical advice.

16. **[An efficient constraint handling method for genetic algorithms](<https://doi.org/10.1016/S0045-7825(99)00389-8>)**,
    Kalyanmoy Deb, _Computer Methods in Applied Mechanics and Engineering_ 2000.
    Advanced · research paper · paid.
    The feasibility rules genetic uses for `violation`: a valid answer always
    beats an invalid one, with no penalty weights to tune.

17. **[A fast and elitist multiobjective genetic algorithm: NSGA-II](https://doi.org/10.1109/4235.996017)**,
    K. Deb, A. Pratap, S. Agarwal, T. Meyarivan, _IEEE Transactions on
    Evolutionary Computation_ 2002.
    Advanced · research paper · paid.
    The most-used method for optimizing several competing scores at once.
    genetic ships it as `genetic/NSGA2`
    ([Several goals at once](./multi-objective.md)).
    [pymoo](https://pymoo.org/) implements it in Python.

18. **[The CMA Evolution Strategy: A Tutorial](https://arxiv.org/abs/1604.00772)**,
    Nikolaus Hansen, 2016.
    Advanced · tutorial paper · free.
    CMA-ES is often the strongest choice for problems over real numbers; this
    is its author's own explanation. The reference implementation is
    [pycma](https://github.com/CMA-ES/pycma). `genetic/CMAES` follows this
    tutorial ([how to use it](./representations.md#cma-es-for-real-vectors)).

19. **[No free lunch theorems for optimization](https://doi.org/10.1109/4235.585893)**,
    D. H. Wolpert and W. G. Macready, _IEEE Transactions on Evolutionary
    Computation_ 1997.
    Advanced · research paper · paid.
    Why no search method beats all others on every problem. The reason to
    choose a representation that fits your problem, and to measure.

20. **[Evolution Strategies as a Scalable Alternative to Reinforcement Learning](https://arxiv.org/abs/1703.03864)**,
    T. Salimans, J. Ho, X. Chen, S. Sidor, I. Sutskever, 2017.
    Advanced · research paper · free.
    Evolutionary search training neural networks on over a thousand CPU cores,
    competitive with gradient-based methods. Shows the approach scales.

21. **[Nevergrad](https://github.com/facebookresearch/nevergrad)**, Meta.
    Advanced · Python library and docs · free.
    A large collection of search methods behind one ask/tell interface, the
    same pattern as `GA.ask` and `GA.tell`. Useful for comparing methods on
    your problem.

## Where it is going

22. **[Mathematical discoveries from program search with large language models](https://www.nature.com/articles/s41586-023-06924-6)**,
    B. Romera-Paredes et al. (FunSearch), _Nature_ 2023.
    Advanced · research paper · free to read.
    An evolutionary loop where a language model writes the tweaks to
    candidate programs; it found new results in combinatorics.

23. **[AlphaEvolve](https://deepmind.google/discover/blog/alphaevolve-a-gemini-powered-coding-agent-for-designing-advanced-algorithms/)**,
    Google DeepMind, 2025 ([paper](https://arxiv.org/abs/2506.13131)).
    Entry (blog) and advanced (paper) · free.
    The same idea at larger scale: evolving whole algorithms, with
    improvements to matrix multiplication and to Google's own data-centre
    scheduling.

24. **[OpenEvolve](https://github.com/algorithmicsuperintelligence/openevolve)**.
    Intermediate · open-source Python project · free.
    An open implementation of the AlphaEvolve approach you can run on your
    own problems.

<!--
Link check, 2026-12-04. Command (per URL):
  curl -s -o /dev/null -L --max-time 20 -A 'Mozilla/5.0 (link-check)' -w '%{http_code} %{url_effective}' URL
Titles were confirmed from the fetched <title>; DOIs through api.crossref.org/works/DOI;
YouTube videos through youtube.com/oembed (404 for a missing video).

200 https://natureofcode.com/genetic-algorithms/   (<h1> "Chapter 9: Evolutionary Computing", rechecked 2026-12-04)
200 https://www.youtube.com/watch?v=9zfeTw-uFCw   (oembed 200: "9.1: Genetic Algorithm: Introduction - The Nature of Code")
200 https://www.youtube.com/watch?v=uQj5UNhCPuo   (oembed 200: "Genetic Algorithms Explained By Example", Kie Codes)
200 https://rednuht.org/genetic_cars_2/
200 https://www.youtube.com/watch?v=JBgG_VSP7f8   (oembed 200: "Karl Sims - Evolved Virtual Creatures, Evolution Simulation, 1994")
200 https://rogerjohansson.blog/2008/12/07/genetic-programming-evolution-of-mona-lisa/
200 https://en.wikipedia.org/wiki/Evolved_antenna
200 https://en.wikipedia.org/wiki/Genetic_algorithm
200 https://en.wikipedia.org/wiki/Evolutionary_algorithm
200 https://archive.org/details/introductiontoge00mitc
200 crossref 10.7551/mitpress/3927.001.0001 (Mitchell; the resolved direct.mit.edu page answers 403 to scripts)
200 https://people.cs.gmu.edu/~sean/book/metaheuristics/ (and Essentials.pdf, 200 application/pdf)
200 https://link.springer.com/book/10.1007/978-3-662-44874-8 (crossref title "Introduction to Evolutionary Computing")
200 https://cleveralgorithms.com/nature-inspired/evolution.html
200 https://archive.org/details/geneticalgorithm0000gold
200 https://pmc.ncbi.nlm.nih.gov/articles/PMC7599983/ (crossref 10.1007/s11042-020-10139-6)
200 https://archive.org/details/adaptationinnatu0000holl
200 crossref 10.7551/mitpress/1090.001.0001 (Holland)
200 https://doi.org/10.1016/S0045-7825(99)00389-8 -> linkinghub.elsevier.com (crossref title confirmed)
202 https://doi.org/10.1109/4235.996017 -> ieeexplore.ieee.org (bot challenge; crossref title "A fast and elitist multiobjective genetic algorithm: NSGA-II")
200 https://pymoo.org/
200 https://arxiv.org/abs/1604.00772
200 https://github.com/CMA-ES/pycma
202 https://doi.org/10.1109/4235.585893 -> ieeexplore.ieee.org (bot challenge; crossref title "No free lunch theorems for optimization")
200 https://arxiv.org/abs/1703.03864
200 https://github.com/facebookresearch/nevergrad
200 https://www.nature.com/articles/s41586-023-06924-6
200 https://deepmind.google/discover/blog/alphaevolve-a-gemini-powered-coding-agent-for-designing-advanced-algorithms/ (redirects to deepmind.google/blog/...)
200 https://arxiv.org/abs/2506.13131
200 https://github.com/algorithmicsuperintelligence/openevolve (old URL github.com/codelion/openevolve redirects here)
Moved and replaced: https://cs.gmu.edu/~sean/book/metaheuristics/ now redirects to the department home page.
-->
