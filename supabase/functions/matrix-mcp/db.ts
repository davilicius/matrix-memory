import postgres from 'postgres';
import { annotateMemory, qualityWarnings, currentContext } from './temporal.ts';
import { VERSION, type Backend } from './core.ts';
import { addSpelling } from './spelling.ts';
import { loadSpelling } from './spelling-db.ts';
import { topicScopes, selectRecentTopics, resolveWithRecent } from './current-topic.ts';
const PINNED_DEV_MODEL='Supabase/gte-small@93b36ff09519291b77d6000d2e86bd8565378086';
const isPinned=(profile:string)=>profile==='repository_pinned_dev'||profile==='repository_pinned_local';
const pinnedLabel=(profile:string)=>profile==='repository_pinned_local'?{model_revision:PINNED_DEV_MODEL}:{dev_model:PINNED_DEV_MODEL};

export function makeBackendFactory(databaseUrl:string,maxConnections=4,databaseRole:'authenticated'|'matrix_app_runtime'='authenticated',schemaProfile:'canonical'|'repository_projection'|'repository_pinned_dev'|'repository_pinned_local'='canonical',connectionOptions:any={}) {
  const sharedSql=postgres(databaseUrl,{...connectionOptions,prepare:false,max:maxConnections,idle_timeout:10,connect_timeout:10,max_lifetime:60});
  return {forOwner:(ownerId:string)=>makeBackend(databaseUrl,ownerId,sharedSql,databaseRole,schemaProfile),close:()=>sharedSql.end()};
}

export function makeBackend(databaseUrl:string, ownerId:string,sharedSql?:ReturnType<typeof postgres>,databaseRole:'authenticated'|'matrix_app_runtime'='authenticated',schemaProfile:'canonical'|'repository_projection'|'repository_pinned_dev'|'repository_pinned_local'='canonical'):Backend {
  const OWNER = ownerId;
  const sql=sharedSql??postgres(databaseUrl,{prepare:false,max:1,idle_timeout:10,connect_timeout:10,max_lifetime:60});
  async function tx(fn:(q:any)=>Promise<any>, isolation='') {
    return await sql.begin(isolation,async(q:any)=>{
      if(databaseRole==='matrix_app_runtime'){
        await q`set local role matrix_app_runtime`;
        await q`select set_config('matrix.owner',${OWNER},true),set_config('statement_timeout','12000',true),set_config('lock_timeout','3000',true)`;
      }else{
        await q`set local role authenticated`;
        await q`select set_config('matrix.owner',${OWNER},true),set_config('request.jwt.claim.sub',${OWNER},true),set_config('request.jwt.claims',${JSON.stringify({sub:OWNER,role:'authenticated'})},true),set_config('statement_timeout','12000',true),set_config('lock_timeout','3000',true)`;
      }
      return await fn(q);
    });
  }
  async function enrich(result:any) {
    const seed=[...(result.hits||[]),...(result.associations||[])].map((h:any)=>h.id||h.node_id).filter(Boolean);
    if(!seed.length)return {...result,successor_candidates:[],temporal_truncated:false};
    return await tx(async q=>{
      const rows=await q`with recursive chain(id,path,depth) as (
        select n.id,array[n.id],0 from public.memory_nodes n where n.owner_id=${OWNER}::uuid and n.id=any(${seed}::uuid[])
        union all
        select e.source_node_id,c.path||e.source_node_id,c.depth+1 from chain c join public.memory_edges e on e.target_node_id=c.id
        where e.owner_id=${OWNER}::uuid and e.relation_type='supersedes' and c.depth<8 and not e.source_node_id=any(c.path)
          and (e.valid_from is null or e.valid_from<=now()) and (e.valid_to is null or e.valid_to>now())
      ) select n.id,n.title,n.memory_type,n.summary,left(n.content,900) excerpt,n.occurred_at,n.created_at,n.updated_at,n.lifecycle_status,n.valid_from,n.valid_to,n.truth_status,n.source_id,
        (select jsonb_build_object('type',s.source_type,'title',s.title,'uri',s.uri) from public.sources s where s.id=n.source_id and s.owner_id=${OWNER}::uuid) source,
        coalesce((select jsonb_agg(jsonb_build_object('id',e.source_node_id,'scope',coalesce(e.metadata->>'supersession_scope','unreviewed'),'scope_description',e.metadata->>'scope')) from public.memory_edges e where e.owner_id=${OWNER}::uuid and e.target_node_id=n.id and e.relation_type='supersedes' and (e.valid_from is null or e.valid_from<=now()) and (e.valid_to is null or e.valid_to>now())),'[]'::jsonb) replacements,
        coalesce((select jsonb_agg(case when e.source_node_id=n.id then e.target_node_id else e.source_node_id end) from public.memory_edges e where e.owner_id=${OWNER}::uuid and (e.target_node_id=n.id or e.source_node_id=n.id) and e.relation_type='contradicts' and (e.valid_from is null or e.valid_from<=now()) and (e.valid_to is null or e.valid_to>now())),'[]'::jsonb) contradictions
        from public.memory_nodes n where n.owner_id=${OWNER}::uuid and n.id in (select id from chain) order by n.created_at desc,n.id limit 201`;
      const markDevConflict=(row:any)=>{
        const annotated=annotateMemory(row);
        return isPinned(schemaProfile) && annotated.currentness==='active_candidate'
          && annotated.contradictions?.length
          ? {...annotated,currentness:'conflicted_candidate'} : annotated;
      };
      const byId=new Map(rows.slice(0,200).map((r:any)=>[r.id,markDevConflict(r)]));
      const attach=(h:any)=>({...h,...(byId.get(h.id||h.node_id)||{currentness:'unknown'}),content:undefined});
      return {...result,hits:(result.hits||[]).map(attach),associations:(result.associations||[]).map(attach),successor_candidates:rows.slice(0,200).filter((r:any)=>!seed.includes(r.id)).map(markDevConflict),temporal_truncated:rows.length>200,temporal_depth_limit:8};
    });
  }
  async function finishSearch(result:any,args:any){
    const baseline=await enrich(result);
    return await addSpelling(baseline,args.query,terms=>tx(q=>loadSpelling(q,OWNER,args,terms)),enrich);
  }
  return {
    async supersede(args){return await tx(async q=>{
      const payload={...args,replacement:{...args.replacement,metadata:{...args.replacement.metadata,channel:'matrix-mcp'}}};
      const result=(await q`select public.matrix_supersede(${q.json(payload)}::jsonb) as result`)[0].result;
      return {...result,quality_warnings:qualityWarnings(args.replacement)};
    });},
    async resolve_current({query,limit,topic}){
      const {baseline,recent}=await resolveWithRecent(
        ()=>this.search({query,limit,hops:1}),
        ()=>tx(async q=>{
          const entities=await q`select id,kind,canonical_name,aliases from public.entities where owner_id=${OWNER}::uuid and kind in ('project','organization','technology','device') order by id limit 501`;
          const scopes=topicScopes(query,entities.slice(0,500),topic);
          if(!scopes.length)return {status:'no_named_topic',items:[],topics:[],catalog_truncated:entities.length>500,coverage:'no_named_topic_no_recent_supplement'};
          const rows=await q`select n.id,n.title,n.lifecycle_status,n.occurred_at,n.created_at,n.valid_from,n.valid_to,
            coalesce((select jsonb_agg(me.entity_id) from public.memory_entities me where me.owner_id=${OWNER}::uuid and me.memory_node_id=n.id),'[]'::jsonb) entity_ids
            from public.memory_nodes n where n.owner_id=${OWNER}::uuid and n.lifecycle_status='active'
              and (n.valid_from is null or n.valid_from<=now()) and (n.valid_to is null or n.valid_to>now())
            order by coalesce(n.occurred_at,n.created_at) desc,n.id desc limit 201`;
          const items=selectRecentTopics(rows.slice(0,200),scopes,limit);
          if(items.length){
            const ids=items.map((m:any)=>m.id);
            await q`insert into public.retrieval_history(owner_id,query_text,result_node_ids,metadata) values(${OWNER}::uuid,${query},${ids}::uuid[],${q.json({channel:'matrix-mcp',operation:'resolve_current_recent',pool_limit:200,topics:scopes.map(s=>s.term)})})`;
          }
          return {status:items.length?'supplemented':'no_match_in_recent_pool',items,topics:scopes.map(s=>({term:s.term,basis:s.basis})),pool_scanned:Math.min(rows.length,200),pool_truncated:rows.length>200,catalog_truncated:entities.length>500,coverage:'bounded_recent_topic_evidence_not_latest_state_guarantee'};
        }),enrich);
      return {...currentContext(baseline),...(schemaProfile==='repository_projection'?{semantic_equivalence:'unverified',degradation:'lexical_dev_only'}:isPinned(schemaProfile)?{semantic_equivalence:'unverified',language_profile:'es',...pinnedLabel(schemaProfile)}:{}),spelling_candidates:baseline.spelling_candidates,spelling_successor_candidates:baseline.spelling_successor_candidates,spelling_context:baseline.spelling_context,recent_topic_candidates:recent.items,
        recent_successor_candidates:recent.successor_candidates||[],
        recent_context:{...recent,items:undefined,successor_candidates:undefined},
        notice:'Candidatos y evidencia reciente del tema; revisar fuentes, fechas, sustituciones y contradicciones. La fecha de guardado no acredita vigencia y la búsqueda no es exhaustiva.'};
    },
    async search(args){
      const payload={...args,owner_id:OWNER,channel:'matrix-mcp'};
      if(isPinned(schemaProfile)){
        const pinned=PINNED_DEV_MODEL;
        // Queue the query once per owner/text. A different model generation
        // never shares its vector with this DEV space.
        await tx(async q=>{
          await q`insert into public.matrix_recall_requests(owner_id,query_text,query_hash)
            values(${OWNER}::uuid,${args.query},md5(${args.query}))
            on conflict(owner_id,query_hash) do nothing`;
          await q`update public.matrix_recall_requests set status='queued',embedding=null,
              embedding_model=null,expires_at=now()+interval '24 hours'
            where owner_id=${OWNER}::uuid and query_hash=md5(${args.query})
              and query_text=${args.query} and expires_at<=now()`;
        });
        for(let attempt=0;attempt<12;attempt++){
          // The generation check and recall run in one snapshot. A concurrent
          // memory write cannot make the second statement see mixed vectors.
          const state=await tx(async q=>{
            const [memory]=await q`select
                count(*) filter(where embedding is null)::int as pending,
                count(*) filter(where embedding is not null and embedding_status='ready'
                  and embedding_model=${pinned} and embedding_input_hash=
                    md5(concat_ws(E'\n\n',coalesce(title,''),coalesce(summary,''),coalesce(content,''),coalesce(place_text,''))))::int as compatible,
                count(*) filter(where embedding is not null and (embedding_status<>'ready'
                  or embedding_model<>${pinned} or embedding_input_hash is distinct from
                    md5(concat_ws(E'\n\n',coalesce(title,''),coalesce(summary,''),coalesce(content,''),coalesce(place_text,'')))))::int as incompatible
              from public.memory_nodes where owner_id=${OWNER}::uuid and lifecycle_status='active'
                ${args.memory_types?q`and memory_type=any(${args.memory_types}::text[])`:q``}
                ${args.occurred_after?q`and occurred_at>=${args.occurred_after}::timestamptz`:q``}
                ${args.occurred_before?q`and occurred_at<=${args.occurred_before}::timestamptz`:q``}`;
            const [request]=await q`select query_text,status,embedding::text as embedding,embedding_model,expires_at>now() as unexpired
              from public.matrix_recall_requests where owner_id=${OWNER}::uuid and query_hash=md5(${args.query})`;
            if(memory.incompatible===0 && memory.compatible>0 && request?.query_text===args.query && request.status==='ready' &&
               request.embedding_model===pinned && request.embedding && request.unexpired){
              const r=(await q`select public.matrix_recall(${q.json({...payload,
                query_embedding:JSON.parse(request.embedding),channel:'matrix-mcp-pinned'})}::jsonb) as result`)[0].result;
              return {ready:true,result:r,pending:memory.pending};
            }
            return {memory,request};
          },'isolation level repeatable read');
          if(state.ready){
            return await finishSearch({...state.result,mode:schemaProfile==='repository_pinned_local'?'hybrid_pinned_local':'hybrid_dev_pinned',language_profile:'es',semantic_equivalence:'unverified',
              ...pinnedLabel(schemaProfile),coverage:state.pending>0?'partial':'complete',pending_memories:state.pending,
              notice:state.pending>0
                ? 'Cobertura vectorial parcial: recuerdos pendientes sólo participan por FTS; sin paridad alojada.'
                : 'Híbrido con ONNX público fijado; sin paridad demostrada con el runtime alojado.'},args);
          }
          if(state.memory.incompatible>0 || state.memory.compatible===0 || state.request?.status==='error' ||
             (state.request?.embedding_model && state.request.embedding_model!==pinned))break;
          if(attempt<11)await new Promise(r=>setTimeout(r,250));
        }
        const r=await tx(async q=>(await q`select public.matrix_recall(${q.json({...payload,channel:'matrix-mcp-queue-fallback'})}::jsonb) as result`)[0].result);
        return await finishSearch({...r,mode:'text_fallback',language_profile:'es',...pinnedLabel(schemaProfile),semantic_equivalence:'unverified',
          degradation:schemaProfile==='repository_pinned_local'?'pinned_local_queue_not_ready':'pinned_dev_queue_not_ready',
          notice:'Cola o modelo no listo; esta consulta usó sólo FTS español.'},args);
      }
      if(schemaProfile==='repository_projection'){
        // DEV lexical path: the hosted semantic RPC also enqueues into a
        // private pgmq pipeline absent from this projection. Do not poll it or
        // treat deterministic worker vectors as model-equivalent embeddings.
        const r=await tx(async q=>(await q`select public.matrix_recall(${q.json({...payload,channel:'matrix-mcp-dev-lexical'})}::jsonb) as result`)[0].result);
        return await finishSearch({...r,mode:'text_fallback',semantic_equivalence:'unverified',
          notice:'Perfil DEV léxico: FTS español y evidencia ortográfica acotada; sin búsqueda semántica ni híbrida equivalente.'},args);
      }
      for(let attempt=0;attempt<4;attempt++){
        const r=await tx(async q=>(await q`select public.matrix_semantic_recall(${q.json(payload)}::jsonb) as result`)[0].result);
        if(r.status==='ready')return await finishSearch({...r.result,mode:'hybrid'},args);
        if(attempt<3)await new Promise(r=>setTimeout(r,1000));
      }
      const r=await tx(async q=>(await q`select public.matrix_recall(${q.json({...payload,channel:'matrix-mcp-text-fallback'})}::jsonb) as result`)[0].result);
      return await finishSearch({...r,mode:'text_fallback',notice:'El índice semántico no estuvo listo; esta consulta usó búsqueda textual.'},args);
    },
    async fetch({id,offset,length}){const fetched=await tx(async q=>{
      const rows=await q`select (to_jsonb(n)-'embedding'-'fts'-'content'-'embedding_error') || jsonb_build_object('content',substring(n.content from ${offset+1}::integer for ${length}::integer),'content_length',length(n.content),'offset',${offset}::integer,'next_offset',case when length(n.content)>${offset+length} then ${offset+length}::integer else null end) as memory,
        (select to_jsonb(s)-'content_text' from public.sources s where s.id=n.source_id and s.owner_id=${OWNER}::uuid) as source,
        coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'name',e.canonical_name,'kind',e.kind,'role',me.role)) from public.memory_entities me join public.entities e on e.id=me.entity_id and e.owner_id=${OWNER}::uuid where me.memory_node_id=n.id and me.owner_id=${OWNER}::uuid),'[]'::jsonb) as entities
        from public.memory_nodes n where n.owner_id=${OWNER}::uuid and n.id=${id}::uuid`;
      if(!rows.length)throw new Error('Recuerdo no encontrado.');
      if(offset===0){
        await q`update public.memory_nodes set recall_count=recall_count+1,last_recalled_at=now() where owner_id=${OWNER}::uuid and id=${id}::uuid`;
        await q`insert into public.retrieval_history(owner_id,query_text,result_node_ids,metadata) values(${OWNER}::uuid,${'fetch:'+id},array[${id}::uuid],${q.json({channel:'matrix-mcp',operation:'fetch'})})`;
      }
      return rows[0];
    });
      const context=await enrich({hits:[{id}],associations:[]});
      return {...fetched,memory:{...context.hits[0],...fetched.memory},successor_candidates:context.successor_candidates};
    },
    async related({id,hops,limit}){const result=await tx(async q=>{
      const exists=await q`select id from public.memory_nodes where owner_id=${OWNER}::uuid and id=${id}::uuid`;if(!exists.length)throw new Error('Recuerdo no encontrado.');
      const rows=await q`select * from public.memory_context(array[${id}::uuid],${hops}) where node_id<>${id}::uuid limit ${limit+1}`;
      const edges=await q`select id,source_node_id,target_node_id,relation_type,weight,confidence,valid_from,valid_to from public.memory_edges where owner_id=${OWNER}::uuid and (source_node_id=${id}::uuid or target_node_id=${id}::uuid) order by weight desc,id limit 101`;
      return {id,hops,memories:rows.slice(0,limit),has_more:rows.length>limit,direct_relations:edges.slice(0,100),relations_truncated:edges.length>100};
    });
      const context=await enrich({hits:result.memories,associations:[]});
      return {...result,memories:context.hits,successor_candidates:context.successor_candidates};
    },
    async list_recent({limit,cursor,memory_type}){
      let c:{created_at:string,id:string}|null=null;
      if(cursor){try{c=JSON.parse(atob(cursor));if(!c || !/^[0-9a-f-]{36}$/.test(c.id)||!Number.isFinite(Date.parse(c.created_at)))throw 0;}catch{throw new Error('Cursor inválido.');}}
      return await tx(async q=>{
        const rows=await q`select id,event_key,title,memory_type,summary,left(content,600) as excerpt,truth_status,occurred_at,created_at,updated_at,lifecycle_status,valid_from,valid_to,source_id from public.memory_nodes where owner_id=${OWNER}::uuid and lifecycle_status='active' ${memory_type?q`and memory_type=${memory_type}`:q``} ${c?q`and (created_at,id)<(${c.created_at}::timestamptz,${c.id}::uuid)`:q``} order by created_at desc,id desc limit ${limit+1}`;
        const items=rows.slice(0,limit);const last=items.at(-1);
        return {items,next_cursor:rows.length>limit?btoa(JSON.stringify({created_at:last.created_at,id:last.id})):null};
      });
    },
    async remember(args){return await tx(async q=>{
      const payload={...args,owner_id:OWNER,lifecycle_status:'active',metadata:{...args.metadata,channel:'matrix-mcp'}};
      const result=(await q`select public.matrix_remember(${q.json(payload)}::jsonb) as result`)[0].result;
      if(result.status==='existing'){
        const match=(await q`select title=${args.title} and content=${args.content} as same_content from public.memory_nodes where owner_id=${OWNER}::uuid and id=${result.memory_id}::uuid`)[0];
        result.same_content=match?.same_content??false;
        if(!result.same_content)result.notice='La event_key ya existe con otro contenido; no se sobrescribió. Revisar el recuerdo existente.';
      }
      return {...result,quality_warnings:qualityWarnings(args)};
    });},
    async status(){return await tx(async q=>{
      const info=schemaProfile==='canonical'?(await q`select public.matrix_schema_info() as contract`)[0].contract:{schema_version:null};
      const stats=(await q`select count(*)::int as memories,count(*) filter(where lifecycle_status='active')::int as active,count(*) filter(where embedding is not null)::int as indexed,max(created_at) as last_saved_at from public.memory_nodes where owner_id=${OWNER}::uuid`)[0];
      return {status:'ok',server_version:VERSION,schema_version:info.schema_version,identity:'Matrix owner',...(schemaProfile==='repository_projection'?{profile:'repository_projection',canonical_contract:'unverified'}:isPinned(schemaProfile)?{profile:schemaProfile,language_profile:'es',...pinnedLabel(schemaProfile),canonical_contract:'unverified',semantic_equivalence:'unverified'}:{}),permissions:['resolve_current','search','fetch','related','list_recent','remember','supersede','status'],...stats};
    });}
  };
}
