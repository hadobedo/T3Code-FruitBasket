export const sourceControlClients={findByChangeRequestUrl:()=>null,get:provider=>({changeRequest:{
  singular:provider==='gitlab'?'merge request':'pull request'
}})};
